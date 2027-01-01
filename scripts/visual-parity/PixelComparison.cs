using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public sealed class PixelComparison
{
    public long WholeWindowChanged { get; private set; }
    public long RegionChanged { get; private set; }
    public long Accepted { get; private set; }

    public static PixelComparison Compare(
        string directory, string name, Rectangle region, int width, int height, string regionName,
        Rectangle[] reviewed, string reviewedApp)
    {
        using var app = new Bitmap(Path.Combine(directory, $"app-{name}.png"));
        using var design = new Bitmap(Path.Combine(directory, $"design-{name}.png"));
        if (app.Width != width || app.Height != height || design.Width != width || design.Height != height)
            throw new ArgumentException($"PNG dimensions do not match the recorded viewport and DPI for {name}.");

        var viewport = new Rectangle(0, 0, width, height);
        if (region.Width <= 0 || region.Height <= 0 || !viewport.Contains(region))
            throw new ArgumentException($"Comparison bounds leave the viewport for {name}.");

        var first = ReadPixels(app, viewport);
        var second = ReadPixels(design, viewport);
        byte[] approved = null;
        if (reviewed.Length > 0)
        {
            using var baseline = new Bitmap(reviewedApp);
            if (baseline.Width != width || baseline.Height != height)
                throw new ArgumentException($"Wrong reviewed image size for {name}.");
            approved = ReadPixels(baseline, viewport);
        }
        var difference = new byte[first.Length];
        var result = new PixelComparison();
        int stride = width * 4;
        for (int y = 0; y < height; y++)
        {
            for (int x = 0; x < width; x++)
            {
                int offset = y * stride + x * 4;
                if (first[offset + 3] != 255 || second[offset + 3] != 255)
                    throw new ArgumentException($"Expected an opaque Electron screenshot for {name}.");
                difference[offset] = Delta(first[offset], second[offset]);
                difference[offset + 1] = Delta(first[offset + 1], second[offset + 1]);
                difference[offset + 2] = Delta(first[offset + 2], second[offset + 2]);
                difference[offset + 3] = 255;
                if (difference[offset] == 0 && difference[offset + 1] == 0 && difference[offset + 2] == 0)
                    continue;
                result.WholeWindowChanged++;
                if (!region.Contains(x, y)) continue;
                result.RegionChanged++;
                foreach (var area in reviewed)
                {
                    if (!area.Contains(x, y)) continue;
                    if (first[offset] == approved[offset] && first[offset + 1] == approved[offset + 1] &&
                        first[offset + 2] == approved[offset + 2] && approved[offset + 3] == 255)
                        result.Accepted++;
                    break;
                }
            }
        }

        using var diff = new Bitmap(width, height, PixelFormat.Format32bppArgb);
        var data = diff.LockBits(viewport, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
        try
        {
            for (int y = 0; y < height; y++)
                Marshal.Copy(difference, y * stride, IntPtr.Add(data.Scan0, y * data.Stride), stride);
        }
        finally
        {
            diff.UnlockBits(data);
        }
        diff.Save(Path.Combine(directory, $"diff-{name}-whole.png"), ImageFormat.Png);
        if (regionName.Length > 0)
        {
            SaveRegion(directory, $"app-{name}-{regionName}", app, region);
            SaveRegion(directory, $"design-{name}-{regionName}", design, region);
            SaveRegion(directory, $"diff-{name}-{regionName}", diff, region);
        }
        return result;
    }

    private static byte Delta(byte first, byte second) => (byte)Math.Abs(first - second);

    private static byte[] ReadPixels(Bitmap bitmap, Rectangle bounds)
    {
        int stride = bounds.Width * 4;
        var pixels = new byte[stride * bounds.Height];
        var data = bitmap.LockBits(bounds, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            for (int y = 0; y < bounds.Height; y++)
                Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), pixels, y * stride, stride);
        }
        finally
        {
            bitmap.UnlockBits(data);
        }
        return pixels;
    }

    private static void SaveRegion(string directory, string name, Bitmap bitmap, Rectangle bounds)
    {
        using var region = bitmap.Clone(bounds, PixelFormat.Format32bppArgb);
        region.Save(Path.Combine(directory, $"{name}.png"), ImageFormat.Png);
    }
}
