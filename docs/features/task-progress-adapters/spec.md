# Step progress przez adaptery

Status: Delivered (NEKODE-81; bundled adapters and vocabulary amended by NEKODE-192).
Path: `docs/features/task-progress-adapters/spec.md`.

Reguły 26-30 opisują panel aktywnej sesji, reguły 31-37 opisują listę zadań projektu, a reguły 38-44 opisują checkpointy i dostępne pomiary (NEKODE-82).

Ten plik jest kontraktem zachowania funkcji. Agenci implementują na jego podstawie. Nie zapisuj tu postępu wykonania, list plików ani historii architektury.

## Goal

Pokazać postęp zadań agentów w projekcie na podstawie danych z adaptera, którego użytkownik świadomie wybrał w ustawieniach projektu. Użytkownik może przejrzeć postęp aktywnej sesji lub wybrać dowolne zadanie ze snapshotu projektu. Adapter interpretuje format work record, a NeKode wyświetla znormalizowane dane. Dowolny zewnętrzny harness albo własny format plików podłącza się wyłącznie adapterem. Widok odróżnia błąd, nieaktualne dane i brak zadań.

## Related requirements

- NEKODE-81 (opis karty zaktualizowany 2026-10-23).
- Decyzje użytkownika z 2026-10-23: każde źródło jest adapterem, konfiguracja jest jawna i może być kopiowana jednorazowo. [Work record progress](../work-record-progress/spec.md) (NEKODE-192) zmienia nazwę zakładki na `Step progress`, dodaje dwa adaptery dostarczane z aplikacją i posiada kanoniczne słownictwo oraz format lokalnego work record.
- Wzorzec adapterów: [kanban-adapter-interface](../kanban-adapter-interface/spec.md) (Behaviour 1-8) i [usage-quota](../usage-quota/spec.md) (reguły 12-13: harmonogram, single-flight, pauza okna).
- Projekty WSL: [project-environments](../project-environments/spec.md) (reguła 9) i [ADR WSL](../../architecture/project-environment-adapters.md).
- Etykiety sesji: [session-labels](../session-labels/spec.md) (reguła 6: zachować wyświetlanie postępu; `task_ref` zapisany przy starcie z kanbanu).
- Kontrakt źródłowy dla zewnętrznego adaptera: `task-status --json`, `schema_version: 2`.

## Scope

- Odkrywanie dwóch adapterów dostarczanych z aplikacją oraz adapterów użytkownika w stałym katalogu, walidacja manifestu i niezmieniony protokół procesu v1.
- Zakładka `Step progress` w Project Settings: wybór adaptera albo `None`, formularz pól z manifestu, `Test`, kopiowanie konfiguracji z innego projektu, stan ostatniego odczytu.
- Usługa w procesie głównym: odczyt snapshotu, walidacja modelu, stany błędów, znacznik nieaktualności, obserwacja plików, odpytywanie zapasowe, sprzątanie.
- Znormalizowany model postępu w kontrakcie IPC i zdarzenie aktualizacji dla renderera.
- Dopasowanie czatu do zadania i zasilenie istniejących wskaźników nowym modelem.
- Rozwinięcie kroków zadania powiązanego z aktywną sesją w wierszu akcji (NEKODE-82, etap 1).
- Lista rekordów postępu projektu i wybór szczegółów zadania z zakładki projektu (NEKODE-82, etap 2).
- Checkpointy, dostępne pomiary czasu, wskazówka aktywności z rekordu oraz zachowanie zarchiwizowanych zakończonych rekordów w adapterze `Agent Harness` (NEKODE-82, etap 3).
- Usunięcie `TaskRecordService` (parser `task.md`) oraz pola `task` z `ChatInfo`.
- Dokumentacja protokołu dla autorów adapterów, z ogólną komendą instalacji zewnętrznego adaptera, oraz przykładowy adapter protokołu w `adapters/` (nie jest dostarczany z aplikacją).

## Non-goals

- Biblioteka szablonów adapterów i tworzenie nowych szablonów w UI. Wybór adaptera nie jest wyborem szablonu.
- Brak dokładnego procentu nakładu pracy, ETA, nowej telemetrii ani potwierdzenia działania żywego procesu w widoku postępu (`activity` to wyłącznie wskazówka z rekordu; aktywność sesji należy do NEKODE-4).
- Lista rekordów postępu służy wyłącznie do podglądu. Kontrakt [Project home](../project-home/spec.md) opisuje listę work items, ich edycję i uruchamianie pracy.
- Zapis do rekordów zadań, sterowanie workflow, telemetria, model aktywności procesu, stan sesji (NEKODE-4).
- Ustawienie globalne w App Settings i dziedziczenie konfiguracji między projektami. Kopiowanie jest jednorazowe.
- Wybór, nadpisanie lub przeglądanie katalogu adapterów oraz pola konfiguracji wybierające katalog (decyzja użytkownika 2026-10-23).
- Serwer, demon adaptera, obowiązkowa baza danych dla snapshotów (snapshoty żyją w pamięci procesu głównego).
- Uruchamianie adaptera wewnątrz WSL przez NeKode. Adapter działa na hoście; komendy w WSL uruchamia sam (Behaviour 14).

## Behaviour

### Adaptery i protokół

1. Odkrywanie przy każdym `taskProgress:adaptersList` czyta najpierw adaptery dostarczane z aplikacją, potem jeden poziom stałego katalogu użytkownika `<userData>/task-progress-adapters`. Nie ma ustawienia ani wyboru katalogu. Poprawny `adapter.json` użytkownika o tym samym `id` zastępuje adapter dostarczony z aplikacją. Niepoprawny manifest jest pomijany z ostrzeżeniem wskazującym ścieżkę i nie zastępuje poprawnego adaptera. Duplikaty użytkownika zachowują pierwszy katalog w porządku leksykograficznym. Brak katalogu użytkownika nie jest błędem i nie usuwa adapterów dostarczanych z aplikacją.
2. Manifest: `{ id, name, kind: "task-progress", protocolVersion: 1, invocation: { command, args? }, environments?: ["local" | "wsl"], configSchema: [ { key, label, type, required?, options?, default? } ] }`. `type` to `string | select | boolean`. `environments` domyślnie `["local"]`. Manifest z innym `kind` lub `protocolVersion` jest odrzucany. Pól `secret` nie ma w v1.
3. Wywołanie: jeden proces na żądanie, `invocation.command` i `invocation.args` jako argv bez powłoki, cwd to katalog adaptera. NeKode pisze jeden obiekt JSON na stdin i zamyka stdin, czyta stdout do EOF i oczekuje jednego obiektu JSON. stderr służy tylko diagnostyce. Limit czasu 15 s z zabiciem drzewa procesów, limit stdout 10 MB. Kod wyjścia 0 przy `ok: true`, 1 przy `ok: false`. Każde inne zachowanie to błąd protokołu.
4. Żądanie: `{ protocolVersion: 1, action, config, project }`, gdzie `project` to `{ root, environment: "local" | "wsl", distribution?, linuxRoot? }`. `root` to ścieżka projektu na hoście (dla WSL ścieżka UNC). Wartości konfiguracji nigdy nie trafiają do argv ani zmiennych środowiskowych.
5. Akcje:
   - `test`: sprawdza konfigurację wobec projektu i zwraca `{ summary }` (krótki tekst, na przykład liczba znalezionych rekordów).
   - `snapshot`: zwraca `{ schemaVersion: 1, generatedAt, watch, tasks }` według Data / API.
6. Odpowiedź błędu: `{ ok: false, error: { code, message } }`, gdzie `code` to `config | runtime | unsupported_source | transient | internal`. `runtime` oznacza brak programu, interpretera lub komendy źródła. `unsupported_source` oznacza format lub wersję źródła, której adapter nie obsługuje. `transient` oznacza chwilowy stan, na przykład wyścig z przenoszeniem rekordu do archiwum.

### Adaptery dostarczane z aplikacją

NeKode dostarcza `NeKode work record` (id `nekode-work-record`, katalog `task-progress-nekode-work-record`) oraz opcjonalny `Agent Harness` (id `agent-harness`, katalog `task-progress-agent-harness`). Oba mają `kind: "task-progress"`, protokół v1, `node adapter.cjs`, pusty `configSchema` i domyślne `environments: ["local"]`. Powiązanie projektu WSL kończy się `environment_unsupported` bez procesu.

W checkoutcie są w `<appPath>/adapters/<name>`; `electron-builder.yml` kopiuje je przez `extraResources` do `<resources>/task-progress-adapters/<name>`. Proces używa `process.execPath` z `ELECTRON_RUN_AS_NODE=1`; bezpiecznik RunAsNode pozostaje włączony. Lista IPC oznacza je opcjonalnym `bundled: true`. Poprawne nadpisanie użytkownika zachowuje własne wywołanie i nie jest oznaczone jako bundled.

`NeKode work record` skanuje rekurencyjnie literalne `progress.md` w `work/` i `work-completed/`, bez symlinków i junctions. Pełny ref to nazwa bezpośredniego katalogu nadrzędnego. Jeden aktywny work record wygrywa ze zarchiwizowanym duplikatem; Test liczy pominięte duplikaty. Brak katalogów daje pusty snapshot, nie błąd. Odczytuje wyłącznie blok `nekode-state`; brak bloku, niepoprawny blok lub nieobsługiwana wersja pozostają widoczne jako błędy rekordu bez wskaźnika. Istniejące pliki bez bloku nadal działają w Resume. [Lokalny workflow](../local-task-workflow/spec.md#work-record-state-block) dokumentuje blok, a [kontrakt work record progress](../work-record-progress/spec.md) posiada pełną walidację i mapowanie.

`Agent Harness` odkrywa w katalogu projektu ścieżki regularnych plików `.agents/tasks/*/task.md` oraz `.agents/tasks/archive/*/task.md` (bez parsowania ich treści i bez podążania za symlinkami ani junctions) i przekazuje je bez powłoki do `python .agents/scripts/task-status --json <paths...>`. Brak obu katalogów lub brak plików `task.md` daje pusty snapshot bez uruchamiania Pythona. Wymaga `schema_version: 2` oraz tablicy `tasks` i mapuje zewnętrzny format na snapshot, w tym `createdAt`, `completedAt`, `reviews`, `corrections`, `checkpoints` oraz opcjonalne `timing`. Nie parsuje `.agents/tasks` samodzielnie. Brak Python, skryptu lub błąd komendy daje typowany błąd runtime; wadliwy JSON, duplikaty lub wadliwe rekordy dają błąd protokołu, nieobsługiwana wersja daje `unsupported_source`. Nie ma fallbacku. Snapshot zachowuje zakończone rekordy z archiwum, a archiwalny niezakończony rekord pozostaje `active` lub `blocked` z `location: "archived"`. Obserwuje rekurencyjnie `.agents/tasks`; lokalny adapter obserwuje istniejące `work/` oraz `work-completed/`. Test zwraca krótki opis liczby odczytanych rekordów i problemów.

Adaptery są tylko do odczytu: nie zapisują rekordów, nie zmieniają kart, nie instalują workflow i nie wykonują przejść lifecycle. Rdzeń waliduje wyłącznie snapshot. Scheduler, dopasowanie, pauza, nieaktualność, zewnętrzny protokół v1, kanały IPC i zapisane klucze pozostają bez zmian.

### Ustawienia projektu

7. Project Settings ma zakładkę `Step progress` obok `Work items`. Opis mówi, że odczytuje opcjonalne dane kroków przez adapter postępu. Lista zawiera `None` (domyślnie), adaptery dostarczane z aplikacją, a potem adaptery użytkownika (nazwa, id). Nie ma biblioteki szablonów, `New template` ani zapisu jako szablon. Wybór adaptera pokazuje formularz z `configSchema`; pola wymagane są oznaczone. `Save` zapisuje id adaptera i wartości pól. `None` usuwa powiązanie i zachowuje zapisane wartości pól.
8. `Test` uruchamia akcję `test` z bieżącymi, także niezapisanymi wartościami, bez ich zapisu. Wynik (sukces z `summary` albo typowany błąd) jest pokazany w zakładce, nie w toaście.
9. `Copy from project` pokazuje listę innych projektów z zapisanym powiązaniem. Wybór kopiuje id adaptera i wartości pól do formularza bez zapisu; użytkownik zatwierdza przez `Save`. Kopia jest jednorazowa: późniejsze zmiany w projekcie źródłowym nie zmieniają kopii.
10. Zakładka nie ma wyboru ani przeglądania katalogu adapterów. Pusty stan wyjaśnia, że adaptery `NeKode work record` i `Agent Harness` są dołączone, a zewnętrzne adaptery instaluje się w stałym katalogu użytkownika; odsyła do README protokołu. Lista jest odświeżana przy każdym otwarciu zakładki.
11. Zakładka pokazuje stan ostatniego odczytu dla projektu: czas ostatniego poprawnego snapshotu, liczbę zadań i bieżący błąd, jeśli jest.
12. Zapis, zmiana adaptera i `None` unieważniają snapshot projektu i zatrzymują jego obserwację przed uruchomieniem nowej. `projects:remove` usuwa klucze powiązania i konfiguracji projektu oraz zatrzymuje obserwację.

### Odczyt i odświeżanie

13. Bez powiązania NeKode nie uruchamia adaptera, nie czyta plików rekordów i nie obserwuje katalogów tego projektu. Wskaźniki postępu są wtedy ukryte.
14. Projekt WSL wymaga adaptera z `"wsl"` w `environments`. W przeciwnym razie `Test` i odczyt kończą się błędem `environment_unsupported` widocznym w zakładce, bez uruchamiania procesu. Adapter działa na hoście i dostaje `distribution` oraz `linuxRoot`; jeśli musi wykonać komendę w projekcie WSL, uruchamia ją sam w tej dystrybucji. NeKode nie uruchamia komend Windows wewnątrz projektu WSL.
15. Proces główny obserwuje projekt z powiązaniem, gdy renderer zgłasza go jako widoczny: projekt wybrany albo rozwinięty w lewej nawigacji. Renderer zgłasza pełny zbiór widocznych projektów (`taskProgress:observe`); projekt spoza zbioru przestaje być obserwowany w ciągu 1 s.
16. Rozpoczęcie obserwacji wykonuje jeden odczyt `snapshot`. Pole `watch` z odpowiedzi wskazuje katalogi do obserwacji względem `project.root`. Zmiana w nich planuje kolejny odczyt po 300 ms ciszy; seria zmian daje jeden odczyt. Obserwacja katalogów jest odnawiana po każdym snapshocie, gdy `watch` się zmieni.
17. Odpytywanie zapasowe: co 60 s, gdy obserwacja katalogów działa; co 10 s, gdy nie działa (błąd obserwacji, katalog nieistniejący, projekt WSL przez UNC). Minimalny odstęp między odczytami to 2 s. W danym projekcie trwa najwyżej jeden odczyt; zmiany w trakcie dają jeden kolejny odczyt po jego zakończeniu.
18. Ukryte lub zminimalizowane okno wstrzymuje odczyty i odpytywanie. Pokazanie okna wykonuje jeden zaległy odczyt. Zamknięcie aplikacji zatrzymuje obserwacje i zabija trwające procesy adapterów.
19. Błąd `transient` lub błąd protokołu jest ponawiany po 1 s, 2 s i 4 s z zachowaniem ostatniego poprawnego snapshotu bez znacznika nieaktualności. Po wyczerpaniu prób snapshot zostaje oznaczony jako nieaktualny. Błędy `config`, `runtime`, `unsupported_source` i `environment_unsupported` od razu oznaczają snapshot jako nieaktualny i wstrzymują automatyczne odczyty do zmiany konfiguracji, ręcznego `Test` lub następnej zmiany w obserwowanych katalogach.
20. Zadanie, które znika z poprawnego snapshotu, a było widoczne w poprzednim, jest usuwane dopiero po potwierdzającym odczycie po 1 s. To chroni przed wyścigiem z przenoszeniem rekordu do archiwum.
21. Wynik odczytu, który zakończy się po zmianie powiązania, usunięciu projektu albo zakończeniu obserwacji, jest odrzucany. Wynik nigdy nie trafia do innego projektu niż ten, dla którego uruchomiono adapter.

### Wyświetlanie

22. Renderer dostaje snapshoty zdarzeniem `taskProgress:changed` i przy starcie przez `taskProgress:get(projectId)`. `chats:list` nie zwraca już postępu.
23. Dopasowanie czatu do zadania w obrębie jednego projektu, w kolejności: zapisany `taskRef` czatu, a potem pierwszy token w nazwie czatu w formacie `<LITERY>-<CYFRY>` (bez prefiksu powłoki w nawiasach). Token pasuje do zadania, gdy jest równy jego `ref` bez względu na wielkość liter, albo gdy `id` zadania jest równe tokenowi lub zaczyna się od tokenu i `-`. Przy kilku dopasowaniach wygrywa zadanie w stanie `active` lub `blocked`, potem zadanie z nowszym `updated`. Skrót `n74` i dopasowanie po całej nazwie czatu przestają działać.
24. Licznik w lewej nawigacji i `TaskProgressButton` zachowują obecny wygląd i etykiety dostępności. Krok bieżący to krok o `currentStepId`, a bez niego pierwszy nieukończony; zadanie `completed` pokazuje ostatni krok. Nazwa kroku to `currentLabel` zadania, jeśli jest, w przeciwnym razie etykieta kroku. `corrections` daje dopisek ` · fix:N`.
25. Nieaktualny snapshot wyświetla wskaźniki przygaszone, a etykieta dostępności i podpowiedź zaczynają się od `Out of date:` z komunikatem błędu. Zadanie z `recordState` innym niż `valid` nie pokazuje wskaźnika postępu; jego błędy są widoczne w stanie odczytu w zakładce ustawień.

### Rozwinięcie kroków aktywnej sesji

26. Przycisk postępu rozwija niemodalny panel pod całym wierszem akcji, nad główną zawartością. Wysokość panelu jest ograniczona, a jego treść przewija się wewnątrz panelu. Nagłówek podaje ref lub id zadania, dostępny tytuł oraz stan `Active`, `Blocked` lub `Completed`.
27. Kroki tworzą poziomą oś połączonych punktów, pogrupowanych w fazy i wyświetlanych w kolejności ze snapshotu. Każdy krok ze snapshotu ma jeden punkt, a fazy bez kroków są pomijane. Gdy kroki się nie mieszczą, oś przewija się poziomo. Każdy krok ma czytelny stan `Done` albo `Pending` według własnego `done`. Osobne wyróżnienie `Current` wskazuje `currentStepId`, a bez niego pierwszy nieukończony krok. Łącznik z bezpośrednio poprzedzającego ukończonego kroku przechodzi płynnie z koloru ukończenia do koloru bieżącego kroku. Bieżący nieukończony krok ma obracający się pierścień, który pozostaje nieruchomy przy włączonym ograniczeniu ruchu. Zadanie `completed` i zadanie bez wskazanego kroku, którego wszystkie kroki są ukończone, nie mają oznaczenia `Current` w panelu. Pod osią panel pokazuje pozycję bieżącego kroku i dostępne liczniki przeglądów oraz poprawek. Etykiety są dostępne także bez rozróżniania kolorów.
28. Panel pokazuje `Next action` i `Blockers`, gdy snapshot zawiera te wartości. W nieaktualnym snapshocie zachowuje ostatnie poprawne szczegóły i wyświetla `Out of date` z przyczyną. Otwarty panel aktualizuje się po odczycie kolejnego snapshotu dla tego samego zadania. Brak adaptera, poprawnego dopasowanego rekordu lub co najmniej jednego kroku ukrywa przycisk i panel.
29. Kliknięcie przycisku ponownie, kliknięcie poza panelem, `Escape`, zmiana aktywnej sesji lub dopasowanego zadania zamykają panel. Przy otwarciu klawiaturą użytkownik może przejść przez `Tab` z przycisku do przewijanej treści i dalej do elementów aplikacji. `Escape` zwraca fokus do przycisku, jeśli jest nadal dostępny. `aria-expanded` opisuje stan widoczności panelu, a `aria-controls` wiąże przycisk z widoczną treścią.
30. Panel korzysta z tego samego dopasowania, co wskaźnik zwarty, i z faz, kroków oraz pól opcjonalnych obecnego snapshotu. Tożsamość w obrębie sesji pozostaje oparta na `task.id`. Przeniesienie rekordu do archiwum zachowuje stan zadania ze snapshotu. Renderer wyświetla etykiety, blokery i następną akcję jako tekst. Otwieranie panelu nie wywołuje dodatkowego odczytu ani zapisu. Protokół adapterów, kanały IPC i zapisane ustawienia nie zmieniają się.

### Lista zadań projektu

31. Przycisk `Task progress` w wierszu akcji zakładki nazwanej projektem otwiera niemodalny panel z listą rekordów postępu tego projektu. Przycisk jest dostępny bez aktywnej sesji i bez powiązania `Work items`. Lista pochodzi z bieżącego `TaskProgressSnapshot` projektu i odświeża się według reguł 15-22. Otwarcie nie uruchamia dodatkowego odczytu rekordów, zapisu ani sesji.
32. Wiersz listy pokazuje `ref` lub `id`, tytuł, jeśli jest dostępny, oraz stan tekstowy. Domyślnie lista pokazuje poprawne rekordy `active` i `blocked`. Przełącznik `Show completed` dołącza poprawne rekordy `completed`. Filtr opiera się na `state`, więc rekord `archived` w stanie `active` lub `blocked` jest nadal widoczny domyślnie. Rekordy niepoprawne i nieobsługiwane pozostają widoczne jako diagnostyka także przy wyłączonym `Show completed`.
33. Otwarcie panelu pokazuje listę bez wybranego zadania. Wybór poprawnego rekordu pokazuje jego nagłówek, fazy, stany kroków oraz dostępne blokery i następną akcję w formie opisanej dla panelu sesji. Faza zawierająca bieżący krok ma tekstowe wyróżnienie. Zadanie bez zapisanych kroków pokazuje `No steps recorded` i dostępne pola zadania. Jeżeli widok podaje liczbę kroków, opisuje ją jako postęp checklisty. Wybór rekordu `invalid` lub `unsupported` pokazuje stan rekordu i przekazane `errors` jako tekst. Jeśli adapter nie przekazał opisu, widok informuje odpowiednio o niepoprawnym rekordzie lub nieobsługiwanym formacie.
34. Widok odróżnia oczekiwanie na odczyt powiązania lub pierwszy snapshot, brak skonfigurowanego adaptera, poprawny pusty snapshot i brak rekordów pasujących do filtra. Przy braku powiązania pokazuje skrót do `Step progress` w Project Settings tego projektu. Nieudany odczyt powiązania lub snapshotu bez wcześniejszego udanego odczytu pokazuje komunikat błędu. `environment_unsupported` i `unsupported_source` wskazują odpowiednio na brak obsługi środowiska lub źródła.
35. Jeśli istnieje ostatni poprawny snapshot, błąd odczytu zachowuje jego listę i szczegóły. Widok pokazuje przyczynę błędu, a dla `status: "stale"` oznacza zachowane dane jako `Out of date`. `receivedAt: null` oznacza, że nie ma wcześniejszego poprawnego odczytu. Poprawny snapshot po błędzie aktualizuje listę i usuwa komunikat.
36. Wybór jest związany z projektem i `task.id`. Odświeżenie, zmiana stanu lub przeniesienie rekordu do archiwum zachowują otwarte szczegóły tego samego rekordu, także gdy po zakończeniu wiersz znika przez filtr. Potwierdzone zniknięcie rekordu według reguły 20 usuwa wybór i pokazuje komunikat. Zmiana powiązania postępu czyści poprzedni wybór i dane. Zmiana projektu lub wyjście z jego zakładki zamyka panel.
37. Przycisk, przełącznik i wiersze zadań są dostępne z klawiatury. Panel zachowuje tekstowe stany i przewijaną treść w wąskim oknie. `Escape`, jawna kontrolka zamknięcia i ponowna aktywacja przycisku zamykają panel. Przy zamknięciu klawiaturą fokus wraca do przycisku, jeśli jest dostępny.

### Checkpointy i dostępne pomiary

38. Wspólny widok szczegółów zadania (używany w panelu aktywnej sesji i w panelu listy zadań projektu) pokazuje postęp checklisty jako liczbę ukończonych kroków (`Checklist progress: X/Y`, bez procentu nakładu pracy i bez ETA), gdy zadanie ma co najmniej jeden krok. Dostępne znaczniki czasu zadania (`Created`, `Updated`, `Completed`) oraz oznaczenie archiwum (`Archived` dla `location: "archived"`) są wyświetlane na podstawie snapshotu bez zgadywania brakujących dat.
39. Dla każdego kroku z dopasowanym wpisem w `checkpoints` (`stepId`) widok pokazuje czas ukończenia checkpointu obok stanu kroku (z pełnym znacznikiem ISO 8601 UTC w opisie dostępnym lub podpowiedzi). Krok oznaczony `Done` bez wpisu w `checkpoints` zachowuje stan `Done` bez zmyślonego czasu i pokazuje tekstowe oznaczenie braku checkpointu (`No checkpoint`), gdy zadanie ma niepełne checkpointy (część ukończonych kroków ma checkpoint albo zadanie ma inne pomiary `timing`). Wpisy `checkpoints`, których `stepId` nie odpowiada żadnemu krokowi z `phases`, są pokazywane osobno w sekcji pomiarów zamiast znikać.
40. Pole `activity` ze snapshotu (`working`, `waiting`, `idle`) jest wyświetlane z jawnym opisem, że pochodzi z rekordu zadania (`Record activity` / `from record`), nigdy jako potwierdzenie działania procesu terminala ani osobny status zadania. Gdy `activity` ma wartość `null`, widok nie wyświetla zmyślonej aktywności.
41. Protokół snapshotu v1 zyskuje opcjonalne pole `timing` w `TaskProgressItem`: `{ entries: [{ element, kind: "work" | "wait", startedAt, endedAt, durationSeconds }], workSeconds, waitSeconds, elapsedSeconds } | null`. Brak pola lub `null` jest poprawny i normalizowany do `null` dla pełnej kompatybilności wstecznej z `NeKode work record` i zewnętrznymi adapterami v1. Walidator sprawdza niepusty `element`, `kind` z `work | wait`, poprawne znaczniki ISO 8601 UTC lub `null` dla `startedAt` i `endedAt`, nieujemną liczbę całkowitą lub `null` dla `durationSeconds` oraz sum `workSeconds`, `waitSeconds`, `elapsedSeconds`, a także odrzuca wpis z `endedAt` bez `startedAt` oraz wpis z `durationSeconds` przy braku `startedAt` lub `endedAt`.
42. Sekcja pomiarów w szczegółach zadania rozróżnia tekstowo trzy stany (bez polegania wyłącznie na kolorze):
   - zakończony pomiar (`startedAt`, `endedAt` i `durationSeconds` obecne): pokazuje nazwę elementu, rodzaj (`Work` lub `Wait`) oraz zmierzony czas trwania;
   - trwający przedział (`startedAt` obecny, `endedAt` równe `null`): pokazuje nazwę elementu, rodzaj (`Work` lub `Wait`), etykietę `Ongoing` oraz czas rozpoczęcia, bez wyliczania zakończonego czasu trwania;
   - brak pomiaru (`timing` równe `null`, pusta lista `entries` albo wpis bez czasów): pokazuje jawny tekst `No timing measurements recorded` (lub `Not measured` dla niepełnego wpisu/sumy) zamiast przedstawiać brak danych jako `0s`.
43. Adapter `Agent Harness` (zmieniając regułę 32 w `docs/features/work-record-progress/spec.md`) mapuje z `task-status --json`: `createdAt` z `timing.created`, `completedAt` z `timing.completed`, `reviews` jako liczbę wpisów `timing.entries` o `element` równym `review` lub zaczynającym się od `review:`, `corrections` jako liczbę wpisów `timing.entries` o `element` równym `correction` lub zaczynającym się od `correction:`, oraz `timing` z `timing.entries` i sum. Gdy brak zamkniętego wpisu rodzaju `work` lub `wait`, odpowiadająca suma (`workSeconds` / `waitSeconds`) ma wartość `null` zamiast `0`. Gdy brak wpisów `entries` i brak `created`/`completed`, `timing` ma wartość `null`. Adapter przekazuje odkryte ścieżki `.agents/tasks/*/task.md` i `.agents/tasks/archive/*/task.md` do `python .agents/scripts/task-status --json`, zachowując zakończone zarchiwizowane rekordy w snapshocie.
44. Widok nie zakłada szkieletu faz `development`: poprawnie wyświetla dowolne nazwy faz i kroków z `feature`, `refactor`, `analysis`, `debug`, `review`, starszych schematów z niepełnymi lub brakującymi pomiarami, rekordów wznowionych (`reopened`), zarchiwizowanych niezakończonych (`location: "archived"`, `state: "active" | "blocked"`), zakończonych i zarchiwizowanych oraz rekordów `invalid` i `unsupported`.

## Business rules

- Tożsamość zadania to para (id projektu, `task.id`). Przeniesienie rekordu do archiwum zmienia `location` i `path`, a tożsamość zostaje. To samo `task.id` w dwóch projektach to dwa różne zadania.
- `location: "archived"` z `state: "active"` lub `"blocked"` oznacza rekord zarchiwizowany w trakcie zamykania; nie jest to zadanie zakończone. Zakończenie oznacza wyłącznie `state: "completed"`.
- `task.id` jest unikalny w snapshocie. Powtórzony `id` unieważnia cały snapshot jako błąd protokołu.
- Puste `tasks` w poprawnym snapshocie oznacza brak zadań, nie błąd.
- Rdzeń NeKode nie odczytuje plików rekordów zadań. Czyta wyłącznie odpowiedzi adaptera i obserwuje katalogi z `watch`.
- Kopiowanie konfiguracji nie tworzy powiązania między projektami.

## Authorization

Brak kontroli dostępu. Adapter uruchamia się tylko po świadomym wyborze użytkownika w zakładce projektu; wybór adaptera oznacza zgodę na to, co adapter robi z projektem, w tym na uruchamianie komend z repozytorium projektu. Renderer nie może podać własnej komendy ani ścieżki adaptera: proces główny używa wyłącznie odkrytych manifestów. Klucze projektu są zapisywane tylko przez dedykowane kanały IPC z walidacją.

## Data / API

### Snapshot (odpowiedź `snapshot`, `schemaVersion: 1`)

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-10-23T09:27:37Z",
  "watch": [{ "path": ".agents/tasks", "recursive": true }],
  "tasks": [
    {
      "id": "nekode-101-palette-tokens",
      "ref": "NEKODE-101",
      "title": "NEKODE-101: Tokeny palety NeKode Float",
      "state": "completed",
      "location": "archived",
      "recordState": "valid",
      "errors": [],
      "activity": "idle",
      "phases": [
        { "name": "Intake", "steps": [{ "id": "Phase 0.1", "label": "Inspect the repository", "done": true }] }
      ],
      "currentStepId": null,
      "currentLabel": null,
      "corrections": 0,
      "reviews": 0,
      "nextAction": null,
      "blockers": null,
      "createdAt": "2026-10-23T09:14:09Z",
      "updatedAt": "2026-10-23T09:27:37Z",
      "completedAt": "2026-10-23T09:27:37Z",
      "checkpoints": [{ "stepId": "Phase 0.1", "completedAt": "2026-10-23T09:14:57Z" }],
      "timing": {
        "entries": [
          {
            "element": "implement",
            "kind": "work",
            "startedAt": "2026-10-23T09:14:57Z",
            "endedAt": "2026-10-23T09:22:47Z",
            "durationSeconds": 470
          }
        ],
        "workSeconds": 470,
        "waitSeconds": null,
        "elapsedSeconds": 808
      },
      "path": ".agents/tasks/archive/nekode-101-palette-tokens/task.md"
    }
  ]
}
```

- Wymagane: `id` (1-120 znaków), `state` (`active | blocked | completed`), `location` (`live | archived`), `recordState` (`valid | invalid | unsupported`), `phases` (może być puste przy `recordState` innym niż `valid`).
- Opcjonalne: `ref`, `title`, `errors` (lista tekstów), `activity` (`working | waiting | idle`), `currentStepId` (musi wskazywać istniejący krok), `currentLabel` (do 40 znaków), `corrections`, `reviews` (liczby nieujemne), `nextAction`, `blockers` (tekst, `null` oznacza brak), znaczniki czasu ISO 8601 UTC (`createdAt`, `updatedAt`, `completedAt`), `checkpoints`, `timing` (`{ entries, workSeconds, waitSeconds, elapsedSeconds } | null`, domyślnie `null`), `path` (względna, tylko informacyjna).
- `watch[].path` jest względna, bez `..` i bez ścieżek bezwzględnych; ścieżka wychodząca poza `project.root` unieważnia snapshot. Najwyżej 8 wpisów.
- Nieznane pola są ignorowane. Brak wymaganego pola, zły typ albo niespójność (`currentStepId` bez kroku) unieważnia snapshot jako błąd protokołu.

### Model w renderer

`TaskProgressSnapshot { projectId, adapterId, status: "ok" | "stale", tasks: TaskProgressItem[], receivedAt: string | null, error?: { code, message } }`. `TaskProgressItem` odpowiada zadaniu ze snapshotu po walidacji. `SessionTaskProgress` jest wyliczany z `TaskProgressItem` po stronie renderera do zasilenia istniejących komponentów.

### IPC

- `taskProgress:adaptersList()` → `{ adapters, warnings }`.
- `taskProgress:getBinding(projectId)` → `{ adapterId | null, config }`.
- `taskProgress:saveBinding(projectId, adapterId | null, config)`.
- `taskProgress:test(projectId, adapterId, config)` → `{ summary }` albo typowany błąd.
- `taskProgress:observe(projectIds[])`.
- `taskProgress:get(projectId)` → `TaskProgressSnapshot | null`.
- Zdarzenie `taskProgress:changed` z `TaskProgressSnapshot` (albo `{ projectId, cleared: true }`).

### Trwałość

Klucze `app_state`: `project.taskProgressAdapter:<projectId>`, `project.taskProgressConfig:<projectId>` (JSON). Bez migracji schematu. Snapshoty tylko w pamięci.

### Dokumentacja dla autorów adapterów

`adapters/task-progress-example/` zawiera przykładowy adapter protokołu (czyta jeden plik JSON w formacie snapshotu) i `README.md` z opisem protokołu, przykładami oraz komendą instalacji zewnętrznego adaptera:

```powershell
# Windows
New-Item -ItemType Directory -Force "$env:APPDATA\nekode\task-progress-adapters" | Out-Null
Copy-Item -Recurse -Force "<path-to-adapter>" "$env:APPDATA\nekode\task-progress-adapters\<adapter-name>"
```

```sh
# Linux
mkdir -p ~/.config/nekode/task-progress-adapters
cp -r <path-to-adapter> ~/.config/nekode/task-progress-adapters/<adapter-name>
```

## Edge cases

- Adapter zapisany w powiązaniu, a nieobecny w katalogu: błąd `adapter_missing`, snapshot nieaktualny, zakładka pokazuje id brakującego adaptera.
- Katalog z `watch` nie istnieje: odpytywanie co 10 s; utworzenie katalogu wznawia obserwację przy następnym snapshocie.
- Projekt WSL przez UNC: obserwacja katalogów może nie zgłaszać zmian, więc działa odpytywanie co 10 s.
- Bardzo częste zmiany (agent zapisuje rekord wiele razy na sekundę): najwyżej jeden odczyt na 2 s na projekt.
- Dwa czaty dopasowane do tego samego zadania pokazują ten sam postęp.
- Zmiana nazwy katalogu zadania przy tym samym `id`: to samo zadanie.
- Usunięcie projektu w trakcie odczytu: wynik odrzucony, proces zabity, brak zdarzenia dla usuniętego projektu.
- Snapshot z setkami zadań lub ścieżkami z Unicode i spacjami: obsługiwane do limitu 10 MB. W adapterze `Agent Harness` przekazywanie jawnych ścieżek w argv podlega limitowi długości linii poleceń systemu operacyjnego (na Windows około 32 KB); przekroczenie limitu kończy się jawnym typowanym błędem `runtime` zamiast cichego obcięcia listy.

## Errors

Typowane kody w `TaskProgressSnapshot.error` i w wyniku `Test`: `adapter_missing`, `environment_unsupported`, `timeout`, `protocol`, `spawn` (nie udało się uruchomić `invocation.command`) oraz kody adaptera `config`, `runtime`, `unsupported_source`, `transient`, `internal`. Komunikat zawiera id adaptera i akcję; końcówka stderr trafia tylko do logu procesu głównego. Żaden błąd nie jest połykany: każdy kończy się stanem widocznym w zakładce, a przy istniejącym snapshocie także znacznikiem nieaktualności na wskaźnikach. Nie ma cichego powrotu do odczytu plików przez NeKode.

## Acceptance criteria

1. Bez powiązania żaden proces adaptera nie startuje, żaden katalog projektu nie jest obserwowany, a wskaźniki postępu są ukryte.
2. W kodzie `src/` nie ma parsera rekordów zadań; `TaskRecordService` i `ChatInfo.task` nie istnieją.
3. Zakładka `Step progress` pozwala wybrać adapter, wypełnić pola, wykonać `Test`, zapisać, wyczyścić (`None`), skopiować konfigurację z innego projektu. Nie ma w niej wyboru katalogu adapterów ani pól wybierających katalog.
4. Zmiana w obserwowanym katalogu aktualizuje wskaźniki bez ponownego wyboru projektu, w ciągu 3 s dla projektu lokalnego.
5. Przeniesienie rekordu do archiwum zachowuje tożsamość zadania i postęp czatu; zadanie `archived` z `state: "active"` nie jest pokazywane jako zakończone.
6. Te same `task.id` w dwóch projektach nie wpływają na siebie.
7. Zmiana adaptera, `None`, zwinięcie lub usunięcie projektu zatrzymuje obserwację i procesy; spóźniony wynik nie nadpisuje danych innego projektu ani nowego powiązania.
8. Każdy kod błędu z Errors ma widoczny stan w zakładce; przy istniejącym snapshocie wskaźniki są oznaczone jako nieaktualne.
9. Projekt WSL z adapterem bez `"wsl"` kończy się `environment_unsupported` bez uruchamiania procesu.
10. `adapters/task-progress-example/README.md` opisuje protokół i komendę instalacji; przykładowy adapter przechodzi `Test` i `snapshot` w aplikacji.
11. Dwa adaptery dostarczane z aplikacją są dostępne bez instalacji; poprawne nadpisanie użytkownika wygrywa, niepoprawne nie ukrywa adaptera.
12. Lokalny work record zasila Resume i Step progress; niepoprawny blok ukrywa tylko wskaźnik, a Test wyjaśnia powód.
13. Zakładka nie ma kontrolek tworzenia szablonów; oba adaptery są pakowane i obsługują tylko local.

### Panel aktywnej sesji (NEKODE-82, etap 1)

- Kliknięcie i aktywacja klawiaturą przycisku postępu pokazują fazy, rzeczywiste stany kroków oraz dostępne informacje o dalszej pracy. Drugie kliknięcie, kliknięcie poza panelem i `Escape` zamykają go.
- Panel odróżnia nieaktualny snapshot od bieżącego. Odświeżenie danych tego samego zadania od razu aktualizuje treść. Zmiana sesji lub dopasowanego zadania zamyka panel.
- Długi plan w wąskim oknie mieści się w przewijanym panelu, a aplikacja zachowuje dostęp do terminala.

### Lista zadań projektu (NEKODE-82, etap 2)

- Z zakładki projektu bez aktywnej sesji można otworzyć listę, wybrać kolejno różne rekordy i zobaczyć ich rzeczywiste fazy, kroki, stan, blokery i następną akcję.
- Poprawne zadania zakończone pojawiają się po włączeniu `Show completed`. Rekord zarchiwizowany z niezakończonym stanem pozostaje na liście domyślnej. Błędne i nieobsługiwane rekordy pokazują przyczynę problemu.
- Pusty wynik, brak powiązania, oczekiwanie, błąd odczytu i zachowany nieaktualny snapshot są odróżnialne. Zmiana projektu nie pokazuje jego poprzednich danych.
- Odświeżenie tego samego zadania zachowuje wybór i aktualizuje treść. Wybór działa z klawiatury, a `Escape` zamyka panel i przywraca fokus.

### Checkpointy i dostępne pomiary (NEKODE-82, etap 3)

- Panel aktywnej sesji i panel listy zadań projektu pokazują postęp checklisty (`X/Y`, bez procentu nakładu pracy i bez ETA), dostępne checkpointy przy krokach, wskazówkę `activity` opisaną jako pochodzącą z rekordu oraz dostępne pomiary `timing` z wyraźnym rozróżnieniem zakończonego pomiaru, trwającego przedziału (`Ongoing`) i braku pomiaru.
- Adapter `Agent Harness` zachowuje w snapshocie zakończone zarchiwizowane rekordy oraz mapuje `createdAt`, `completedAt`, `reviews`, `corrections` i `timing`, a `NeKode work record` i zewnętrzne adaptery bez `timing` dalej przechodzą walidację i pokazują jawny brak pomiarów.
- Pełny przebieg rzeczywistego zadania w aplikacji (aktywna praca -> blokada -> wznowienie -> zakończenie -> archiwizacja) zachowuje tożsamość i kontekst widoku, a widok poprawnie obsługuje różne `intent` (`development`, `analysis`, `debug`, `review`), niepełne pomiary, rekordy `reopened`, `archived-active`, `invalid` i `unsupported`.
- Raport odbioru integracji w rekordzie zadania zawiera użyte polecenie, wynik, zrzut widoku, wersję harnessu z próby, stwierdzone ograniczenia oraz propozycję kolejnego kroku na podstawie wyniku i bieżącego backlogu (bez rozpoczynania nowej pracy).

## Required tests

### Panel aktywnej sesji (NEKODE-82, etap 1)

- Test w rendererze otwiera panel z wiersza akcji na podstawie snapshotu z wieloma fazami i sprawdza widoczną treść. Dane testowe zawierają nieukończony krok przed bieżącym oraz ukończony krok po nim, żeby odróżnić statusy ze snapshotu od statusów wyliczonych z pozycji. Test obejmuje również stan zadania, następną akcję i blokery.
- Test interakcji sprawdza klawiaturę, `aria-expanded`, domknięcie i powrót fokusu po `Escape`. Test zmiany snapshotu i sesji sprawdza odświeżenie otwartej treści, przyczynę nieaktualności i brak przecieku szczegółów między sesjami.
- Próba w aplikacji potwierdza, że panel rozwija się pod wierszem akcji, pokazuje szczegóły z rzeczywistego odczytu adaptera i pozostawia terminal dostępny. W wąskim oknie sprawdza poziome przewijanie osi, a w niskim pionowe przewijanie panelu. Dowodem jest polecenie, wynik i widok panelu.

### Lista zadań projektu (NEKODE-82, etap 2)

- Testy renderera przechodzą przez wejście z zakładki projektu. Sprawdzają domyślną listę i filtr, wybór różnych rekordów, stany kroków ze snapshotu, poprawny rekord bez kroków, diagnostykę rekordów oraz rozróżnienie stanów odczytu z reguł 34-35.
- Test odświeżania pokrywa zmianę stanu i archiwizację bez utraty wybranych szczegółów, potwierdzone zniknięcie rekordu, czyszczenie po zmianie adaptera oraz izolację projektów z tym samym `task.id`. Test klawiatury sprawdza wejście, wybór i powrót fokusu po `Escape`.
- Próba w Electronie otwiera listę w projekcie bez sesji, wybiera rekordy wbudowanego adaptera, pokazuje filtr i zmianę treści po zapisaniu work recordu. Dowodem jest polecenie, wynik i widok listy ze szczegółami.

### Checkpointy i dostępne pomiary (NEKODE-82, etap 3)

- Walidacja snapshotu (`snapshot.test.ts`): poprawne `timing` z wpisami zamkniętymi i otwartym przedziałem (`endedAt: null`, `durationSeconds: null`), brak `timing` lub `timing: null`, odrzucenie `endedAt` bez `startedAt`, ujemnych sekund, `durationSeconds` bez obu granic oraz złych znaczników UTC.
- Adapter `Agent Harness`: mapowanie `createdAt`, `completedAt`, `reviews`, `corrections`, `checkpoints` i `timing` (w tym `workSeconds: null` / `waitSeconds: null` przy braku zamkniętych wpisów danego rodzaju oraz otwarty przedział `endedAt: null`), odkrywanie rekordów z `.agents/tasks/` i `.agents/tasks/archive/` bez parsowania treści, pusty snapshot przy braku rekordów, odrzucenie symlinków/junctions oraz regresja `NeKode work record` (brak `timing`).
- Renderer (panel aktywnej sesji i panel listy zadań projektu): postęp checklisty `X/Y`, checkpointy dopasowane do kroków i niezmapowane, częściowe checkpointy (krok `Done` z `No checkpoint`), rozróżnienie zakończonych pomiarów, trwającego przedziału (`Ongoing` z czasem startu) i braku pomiarów (`No timing measurements recorded`), wskazówka `activity` z opisem pochodzenia z rekordu, obsługa nie-development `intent` (`analysis`/`debug`/`review`), `archived-active`, `reopened`, `invalid` i `unsupported`, bez polegania wyłącznie na kolorze.
- Próba integracyjna w Electronie z wbudowanym adapterem `Agent Harness` na rzeczywistym projekcie fixture z `task-status`: przejście jednego zadania przez aktywną pracę (z otwartym przedziałem) -> blokadę (`blocked`) -> wznowienie -> zakończenie i archiwizację bez utraty tożsamości i wybranego widoku, wraz z rekordem nie-development (`analysis`/`debug`), rekordem z niepełnymi pomiarami, `archived-active` oraz rekordem `invalid`/`unsupported`. Dowodem jest polecenie, kod wyjścia, wersja harnessu i zrzut widoku.

### Adaptery i wskaźniki zwarte

- Manifest: poprawny, zły `kind`, zła wersja, duplikat id, brak katalogu, nieznany typ pola (w tym `directory`), `environments`.
- Host: sukces, `ok:false` z każdym kodem, zły kod wyjścia, niepoprawny JSON, dwa obiekty JSON, przekroczenie 10 MB, timeout z zabiciem drzewa, błąd uruchomienia.
- Walidacja snapshotu: wymagane pola, typy, duplikat `id`, `currentStepId` bez kroku, `watch` poza projektem, nieznane pola ignorowane.
- Harmonogram: debounce serii zmian, single-flight z jednym odczytem następczym, minimalny odstęp, odpytywanie 60 s i 10 s, pauza okna, ponawianie `transient`, wstrzymanie po błędach konfiguracji, potwierdzenie zniknięcia zadania, odrzucenie spóźnionych wyników, sprzątanie przy zmianie powiązania, zwinięciu i usunięciu projektu.
- Dopasowanie czatu: `taskRef`, token w nazwie z prefiksem powłoki, granica `-` (`NEKODE-8` nie pasuje do `nekode-81-x`), wybór przy kilku dopasowaniach, brak dopasowania.
- Renderer: zakładka ustawień (wybór, `Test`, `Save`, `None`, kopiowanie, pusta lista adapterów, stan odczytu), wskaźniki z nowego modelu, znacznik nieaktualności, brak wskaźnika bez powiązania i przy `recordState` innym niż `valid`.
- Integracja: przykładowy adapter uruchamiany jako prawdziwy proces przez host. Gdy zmienna `NEKODE_TASK_PROGRESS_ADAPTER_DIR` wskazuje katalog zewnętrznego adaptera, test integracyjny uruchamia go na rekordach z fixture (w tym rekord zarchiwizowany i zakończony); bez zmiennej test jest pomijany z jawnym komunikatem.
- Regresja: istniejące testy `TaskProgressButton` i `LeftNavigation` zachowują wygląd i etykiety dostępności.

## Relevant SDD / ADR

- [docs/architecture/project-environment-adapters.md](../../architecture/project-environment-adapters.md) (granica WSL).
- [docs/architecture/sdd.md](../../architecture/sdd.md).
- Wzorzec protokołu: [kanban-adapter-interface](../kanban-adapter-interface/spec.md) Behaviour 1-8.
