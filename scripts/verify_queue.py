"""Local Windows FIFO. Each request owns a locked file until process exit."""

import ctypes as c
from ctypes import wintypes as w
import hashlib
import msvcrt
import os
from pathlib import Path
import subprocess
import sys
import threading
import time

kernel = c.WinDLL("kernel32", use_last_error=True)
kernel.CreateJobObjectW.restype = w.HANDLE
kernel.CreateJobObjectW.argtypes = [c.c_void_p, w.LPCWSTR]
kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
kernel.QueryInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.c_void_p]
kernel.CloseHandle.argtypes = [w.HANDLE]


class ExtendedLimits(c.Structure):
    _fields_ = [
        ("time_limits", c.c_int64 * 2),
        ("flags", w.DWORD),
        ("min_working_set", c.c_size_t),
        ("max_working_set", c.c_size_t),
        ("active_process_limit", w.DWORD),
        ("affinity", c.c_size_t),
        ("priority", w.DWORD),
        ("scheduling", w.DWORD),
        ("io_counters", c.c_uint64 * 6),
        ("memory_limits", c.c_size_t * 4),
    ]


class Accounting(c.Structure):
    _fields_ = [
        ("times", c.c_int64 * 4),
        ("page_faults", w.DWORD),
        ("total", w.DWORD),
        ("active", w.DWORD),
        ("terminated", w.DWORD),
    ]


def checked(result):
    if not result:
        raise c.WinError(c.get_last_error())
    return result


def enter_job(key):
    # A previous supervisor may have exited while Windows still tears down
    # its descendants. Never join or kill an existing job.
    for _ in range(100):
        job = checked(kernel.CreateJobObjectW(None, "Global\\NeKodeVerify-" + key))
        if c.get_last_error() != 183:  # ERROR_ALREADY_EXISTS
            break
        checked(kernel.CloseHandle(job))
        time.sleep(0.1)
    else:
        raise RuntimeError("previous verification job still exists")

    # The sole job handle is non-inheritable. Put this supervisor inside the
    # job BEFORE spawning so there is no interval with an untracked child.
    limits = ExtendedLimits(flags=0x2000)  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    checked(kernel.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits)))
    checked(kernel.AssignProcessToJobObject(job, -1))  # GetCurrentProcess()
    return job  # Keep open through process exit, even on cancellation.


def queue_directory():
    try:
        common = subprocess.check_output(
            ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
            encoding="utf-8",
            stdin=subprocess.DEVNULL,
        ).rstrip("\r\n")
    except FileNotFoundError as error:
        raise RuntimeError("install Git on PATH to identify this checkout") from error
    identity = os.stat(common)
    if not identity.st_ino:
        raise RuntimeError("cannot identify the Git common directory")
    # Use the Windows known folder, independent of individual shell overrides.
    local = c.create_unicode_buffer(260)
    if c.windll.shell32.SHGetFolderPathW(None, 28, None, 0, local) != 0:
        raise RuntimeError("cannot locate LocalAppData")
    key = hashlib.sha256(
        f"{local.value.casefold()}:{identity.st_dev}:{identity.st_ino}".encode()
    ).hexdigest()
    directory = Path(local.value) / "NeKode" / "verify" / key
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def position(directory, ticket):
    # Serialize registration and recovery. Windows releases byte locks on
    # process death. A lockable leftover is stale regardless of age or PID.
    with (directory / "guard").open("a+b") as guard:
        msvcrt.locking(guard.fileno(), msvcrt.LK_LOCK, 1)
        active = []
        for name in os.listdir(directory):
            if name == "guard":
                continue
            if not name.isascii() or not name.isdecimal():
                raise RuntimeError(f"unexpected verification ticket in {directory}")
            path = directory / name
            if ticket and path == Path(ticket.name):
                active.append(int(name))
                continue
            with path.open("r+b") as other:
                try:
                    msvcrt.locking(other.fileno(), msvcrt.LK_NBLCK, 1)
                except PermissionError:
                    active.append(int(name))
                    continue
            path.unlink()
        if ticket is None:
            number = max(active, default=0) + 1
            ticket = (directory / str(number)).open("x+b")
            msvcrt.locking(ticket.fileno(), msvcrt.LK_NBLCK, 1)
            active.append(number)
        return ticket, sorted(active).index(int(Path(ticket.name).name)) + 1


def watch_launcher(pipe):
    # The launcher is the only writer. No PID lookup can confuse it with a
    # newer process. Exit also closes the job and ticket on forced shutdown.
    try:
        os.read(pipe, 1)
    finally:
        os._exit(130)


def run():
    # A blocking CRT read locks its descriptor. Keep fd 0 free for Popen.
    threading.Thread(target=watch_launcher, args=(os.dup(0),), daemon=True).start()
    directory = queue_directory()
    ticket = None
    previous = None
    while True:
        ticket, place = position(directory, ticket)
        if place == 1:
            break
        if place != previous:
            print(f"[verify] waiting, position {place}", flush=True)
            previous = place
        time.sleep(0.2)

    job = enter_job(directory.name)
    print("[verify] starting", flush=True)
    code = subprocess.call(
        [sys.argv[1], "scripts/verify-steps.mjs", *sys.argv[2:]],
        stdin=subprocess.DEVNULL,
    )
    if code == 0:
        info = Accounting()
        while True:
            checked(kernel.QueryInformationJobObject(job, 1, c.byref(info), c.sizeof(info), None))
            if info.active == 1:  # Only this supervisor remains.
                break
            time.sleep(0.1)
    print(f"[verify] completed (exit {code})", flush=True)
    return code


if __name__ == "__main__":
    try:
        sys.exit(run())
    except KeyboardInterrupt:
        sys.exit(130)
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        print(
            f"Cannot coordinate verification: {error}. Check Git, LocalAppData permissions "
            "and running verification jobs, then retry.",
            file=sys.stderr,
        )
        sys.exit(1)
