# Step progress przez adaptery

Status: Delivered (NEKODE-81; bundled adapters and vocabulary amended by NEKODE-192). Amendment approved for NEKODE-209: adapters become domain plugins with the `task-progress` capability (rules 1-6, bundled adapters, 10, 14, 18, Errors, Data / API, acceptance criteria 10, 11, 13-16). Amended 2026-12-17 for task `task-progress-compact-panel`: compact session and project task progress presentation, optional step `shortLabel`, and on-demand details (rules 27-28, 33, 38-44, Data / API). Corrected the same day: the compact step view is the connected timeline bar, not phase-row chips. Amended 2026-12-28 (NEKODE-279): section `task-progress` of the `nekode` prototype, designs revision `f4e31a8d85f045896edd87e9d510eeede30f0706` (rules 26-28, 31-38, 45, Data / API). Rule IDs of the prototype are cited in brackets.

W tym kontrakcie "adapter" oznacza plugin [systemu pluginów](../plugin-system/spec.md) z capability `task-progress`. Nazwy kanałów IPC, kluczy `app_state` i typów (`adapterId`, `TaskProgressAdapterInfo`) pozostają bez zmian.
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
- NEKODE-209 (część NEKODE-201): migracja na [system pluginów](../plugin-system/spec.md), host API 3 (NEKODE-208). Decyzje maintainera z 2026-12-08: (1) plugin task-progress działa tylko wtedy, gdy użytkownik włączył go w App settings > `Plugins`; NeKode nie uruchamia go na żądanie, a powiązanie z wyłączonym pluginem daje typowany błąd z instrukcją włączenia; (2) konfiguracja projektu zostaje w obecnych kluczach `app_state` i trafia do pluginu w parametrach każdego żądania, a formularz opisuje sekcja `taskProgress` w `plugin.json`; (3) jednorazowe adaptery użytkownika w `<userData>/task-progress-adapters` przestają działać i dostają jawny komunikat migracji; stary host procesu na żądanie znika.

## Scope

- Adaptery jako pluginy z capability `task-progress`: lista z odkrywania pluginów, sekcja `taskProgress` manifestu, metody JSON-RPC `taskProgress/test` i `taskProgress/snapshot`, komunikaty migracji dla jednorazowych adapterów użytkownika.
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
- Uruchamianie pluginu task-progress na żądanie albo domyślne włączenie dołączonych pluginów (decyzja 2026-12-08).
- Wypychanie snapshotów z pluginu notyfikacją, `host/exec` dla task-progress i widoki pluginu dla tej domeny. Odczyt pozostaje sterowany harmonogramem NeKode.
- Warstwa zgodności uruchamiająca jednorazowe adaptery `adapter.json` (decyzja NEKODE-208 z 2026-12-07).
- Migracja domen kanban (NEKODE-210) i usage (NEKODE-211).

## Behaviour

### Adaptery i protokół

1. `taskProgress:adaptersList` przy każdym wywołaniu zwraca pluginy ze stanem `ok` w odkrywaniu systemu pluginów (`PluginService.listByCapability("task-progress")`), najpierw dołączone, potem użytkownika, w kolejności nazw. Reguły nadpisania, duplikatów i niepoprawnych manifestów należą do [systemu pluginów](../plugin-system/spec.md) (reguły 2 i 4): poprawny plugin użytkownika o id dołączonego zastępuje go, a niepoprawny go nie ukrywa. Każdy wpis ma `enabled` i `running` z systemu pluginów. `warnings` zawiera jeden komunikat migracji na każdy jednorazowy adapter w `<userData>/task-progress-adapters` (reguła 6a) oraz komunikat dla pluginu `Invalid` lub `Incompatible`, który deklaruje `task-progress`.
2. Manifest: `plugin.json` z `apiVersion: 3` i `capabilities` zawierającym `task-progress`, z opcjonalną sekcją `taskProgress: { environments?: ["local" | "wsl"], configSchema?: [ { key, label, type, required?, options?, default? } ] }`. `type` to `string | select | boolean`, a reguły pól są takie same jak dotąd (klucz, unikalność, `options` tylko dla `select`, typ `default`), z jedną zmianą: nieznany klucz w polu albo w sekcji daje `Invalid`, zgodnie z polityką `plugin.json` (decyzja 2026-12-08). `environments` domyślnie `["local"]`, `configSchema` domyślnie `[]`. Sekcja `taskProgress` bez capability `task-progress`, nieznane pole sekcji albo zły typ pola daje status `Invalid` z komunikatem wskazującym pole. Sekcja nie trafia do formularza App settings > `Plugins`; ten formularz nadal pochodzi z `configSchema` pluginu.
3. Wywołanie: NeKode wysyła żądanie JSON-RPC do działającego, długożyjącego procesu pluginu przez `invokeDomain`. Plugin musi być włączony w App settings > `Plugins` i mieć stan `Running`. Wyłączony plugin daje błąd `plugin_disabled` z komunikatem `Enable "<name>" in Settings > Plugins.` bez żadnego żądania. Plugin włączony, ale nieuruchomiony (`Error`, `Crashed`, nieudany start) daje `plugin_unavailable` z bieżącym statusem pluginu. Gdy plugin startuje, NeKode czeka na koniec inicjalizacji w ramach terminu żądania. Termin żądania to 15 s; przekroczenie daje `timeout` i wysyła `$/cancelRequest`. Anulowanie (zmiana powiązania, koniec obserwacji, usunięcie projektu, zamknięcie aplikacji) wysyła `$/cancelRequest` i odrzuca wynik bez widocznego stanu. Limit linii stdout to 10 MiB (host API 3). stderr służy tylko diagnostyce w statusie pluginu.
4. Parametry obu metod: `{ config, project }`, gdzie `config` to zapisane albo bieżące niezapisane wartości pól projektu (`Record<string, string>`), a `project` to `{ root, environment: "local" | "wsl", distribution?, linuxRoot? }`. `root` to ścieżka projektu na hoście (dla WSL ścieżka UNC). Wartości konfiguracji nigdy nie trafiają do argv ani zmiennych środowiskowych. Plugin obsługuje równoległe żądania dla różnych projektów.
5. Metody:
   - `taskProgress/test`: sprawdza konfigurację wobec projektu i zwraca `{ summary }` (krótki tekst, na przykład liczba znalezionych rekordów).
   - `taskProgress/snapshot`: zwraca `{ schemaVersion: 1, generatedAt, watch, tasks }` według Data / API.
6. Błąd metody to błąd JSON-RPC z `data: { code }`, gdzie `code` to `config | runtime | unsupported_source | transient | internal | protocol`, a `message` jest komunikatem. `protocol` zgłoszony przez plugin oznacza wadliwe dane źródła (na przykład zły JSON lub duplikaty z `task-status`) i daje ten sam kod co błąd protokołu wykryty przez NeKode (decyzja 2026-12-08). `runtime` oznacza brak programu, interpretera lub komendy źródła. `unsupported_source` oznacza format lub wersję źródła, której adapter nie obsługuje. `transient` oznacza chwilowy stan, na przykład wyścig z przenoszeniem rekordu do archiwum. Błąd bez poprawnego `data.code`, wynik niebędący obiektem, nieznana metoda (`-32601`) albo zerwanie procesu w trakcie żądania daje `protocol`.

6a. Jednorazowe adaptery użytkownika (`<userData>/task-progress-adapters/<dir>/adapter.json`) nie są uruchamiane. Każdy taki katalog daje w `warnings` komunikat migracji z NEKODE-208 (nazwa katalogu, plik `adapter.json`, odesłanie do `docs/features/plugin-system/authoring.md`). Zapisane powiązanie z id, którego nie ma wśród pluginów, daje `adapter_missing`; gdy id odpowiada `id` jednorazowego adaptera w tym katalogu, komunikat jest komunikatem migracji zamiast ogólnego braku. Zapisane klucze `app_state` nie są zmieniane ani usuwane.
6b. Zmiana włączenia, uruchomienia lub zestawu pluginów (`plugins:changed` w procesie głównym, `Reload plugins`, instalacja, usunięcie) wykonuje jeden odczyt dla każdego obserwowanego projektu powiązanego z pluginem, którego dotyczy zmiana. Dzięki temu włączenie pluginu usuwa błąd `plugin_disabled` bez ręcznego `Test`. Wyłączenie pluginu w trakcie odczytu anuluje ten odczyt; następny odczyt daje `plugin_disabled`.

### Adaptery dostarczane z aplikacją

NeKode dostarcza dwa pluginy: `NeKode work record` (id `nekode-work-record`, katalog `plugins/task-progress-nekode-work-record`) oraz `Agent Harness` (id `agent-harness`, katalog `plugins/task-progress-agent-harness`). Oba mają `apiVersion: 3`, `capabilities: ["task-progress"]`, `slots: []`, brak `configSchema` pluginu, sekcję `taskProgress` z pustym `configSchema` i domyślnymi `environments: ["local"]`, oraz `invocation` `node dist/index.cjs`. Jak każdy plugin są domyślnie wyłączone (plugin-system, reguła 22). Powiązanie projektu WSL kończy się `environment_unsupported` bez żądania. Id pozostają te same, więc zapisane powiązania działają po włączeniu pluginu bez migracji danych.

Pakowanie i uruchomienie należą do systemu pluginów: nazwy są w `BUNDLED_PLUGINS`, `electron-builder.yml` kopiuje `plugin.json` i `dist/index.cjs` do `<resources>/plugins/<name>`, a proces używa `process.execPath` z `ELECTRON_RUN_AS_NODE=1`; bezpiecznik RunAsNode pozostaje włączony. Wpisy `extraResources` dla `task-progress-adapters` znikają. Lista IPC oznacza dołączone pluginy opcjonalnym `bundled: true`. Poprawne nadpisanie użytkownika nie jest oznaczone jako bundled.

`NeKode work record` skanuje rekurencyjnie literalne `progress.md` w `work/` i `work-completed/`, bez symlinków i junctions. Pełny ref to nazwa bezpośredniego katalogu nadrzędnego. Jeden aktywny work record wygrywa ze zarchiwizowanym duplikatem; Test liczy pominięte duplikaty. Brak katalogów daje pusty snapshot, nie błąd. Odczytuje wyłącznie blok `nekode-state`; brak bloku, niepoprawny blok lub nieobsługiwana wersja pozostają widoczne jako błędy rekordu bez wskaźnika. Istniejące pliki bez bloku nadal działają w Resume. [Lokalny workflow](../local-task-workflow/spec.md#work-record-state-block) dokumentuje blok, a [kontrakt work record progress](../work-record-progress/spec.md) posiada pełną walidację i mapowanie.

`Agent Harness` odkrywa w katalogu projektu ścieżki regularnych plików `.agents/tasks/*/task.md` oraz `.agents/tasks/archive/*/task.md` (bez parsowania ich treści i bez podążania za symlinkami ani junctions) i przekazuje je bez powłoki do `python .agents/scripts/task-status --json <paths...>`. Brak obu katalogów lub brak plików `task.md` daje pusty snapshot bez uruchamiania Pythona. Wymaga `schema_version: 2` oraz tablicy `tasks` i mapuje zewnętrzny format na snapshot, w tym `createdAt`, `completedAt`, `reviews`, `corrections`, `checkpoints` oraz opcjonalne `timing`. Nie parsuje `.agents/tasks` samodzielnie. Brak Python, skryptu lub błąd komendy daje typowany błąd runtime; wadliwy JSON, duplikaty lub wadliwe rekordy dają błąd protokołu, nieobsługiwana wersja daje `unsupported_source`. Nie ma fallbacku. Snapshot zachowuje zakończone rekordy z archiwum, a archiwalny niezakończony rekord pozostaje `active` lub `blocked` z `location: "archived"`. Obserwuje rekurencyjnie `.agents/tasks`; lokalny adapter obserwuje istniejące `work/` oraz `work-completed/`. Test zwraca krótki opis liczby odczytanych rekordów i problemów. `$/cancelRequest` dla trwającego żądania zabija drzewo procesu `task-status` tego żądania; proces pluginu działa dalej.

Adaptery są tylko do odczytu: nie zapisują rekordów, nie zmieniają kart, nie instalują workflow i nie wykonują przejść lifecycle. Rdzeń waliduje wyłącznie snapshot. Mapowanie źródeł, format snapshotu, scheduler, dopasowanie, pauza, nieaktualność, kanały IPC i zapisane klucze pozostają bez zmian.

### Ustawienia projektu

7. Project Settings ma zakładkę `Step progress` obok `Work items`. Opis mówi, że odczytuje opcjonalne dane kroków przez adapter postępu. Lista zawiera `None` (domyślnie), adaptery dostarczane z aplikacją, a potem adaptery użytkownika (nazwa, id). Wyłączony plugin pozostaje na liście z dopiskiem `Disabled` i wskazówką `Enable it in Settings > Plugins`; można go wybrać i zapisać, a odczyt daje `plugin_disabled` (reguła 3). Nie ma biblioteki szablonów, `New template` ani zapisu jako szablon. Wybór adaptera pokazuje formularz z `configSchema`; pola wymagane są oznaczone. `Save` zapisuje id adaptera i wartości pól. `None` usuwa powiązanie i zachowuje zapisane wartości pól.
8. `Test` uruchamia akcję `test` z bieżącymi, także niezapisanymi wartościami, bez ich zapisu. Wynik (sukces z `summary` albo typowany błąd) jest pokazany w zakładce, nie w toaście.
9. `Copy from project` pokazuje listę innych projektów z zapisanym powiązaniem. Wybór kopiuje id adaptera i wartości pól do formularza bez zapisu; użytkownik zatwierdza przez `Save`. Kopia jest jednorazowa: późniejsze zmiany w projekcie źródłowym nie zmieniają kopii.
10. Zakładka nie ma wyboru ani przeglądania katalogu adapterów. Pusty stan wyjaśnia, że adaptery `NeKode work record` i `Agent Harness` są dołączone jako pluginy, a zewnętrzne adaptery instaluje się jako pluginy przez `Install plugin…` w App settings > `Plugins`; odsyła do README przykładu. Komunikaty migracji z `warnings` są widoczne w zakładce. Lista jest odświeżana przy każdym otwarciu zakładki.
11. Zakładka pokazuje stan ostatniego odczytu dla projektu: czas ostatniego poprawnego snapshotu, liczbę zadań i bieżący błąd, jeśli jest.
12. Zapis, zmiana adaptera i `None` unieważniają snapshot projektu i zatrzymują jego obserwację przed uruchomieniem nowej. `projects:remove` usuwa klucze powiązania i konfiguracji projektu oraz zatrzymuje obserwację.
    Zakładka realizuje sekcję `project-progress` prototypu `nekode` z designs w rewizji `33682c31cf81fc3751804ac32b328b0f5bd83167` (NEKODE-280):
    - `project-progress.draft`: niezapisane wartości przetrwają zmianę sekcji ustawień, zamknięcie Project Settings i zmianę projektu, osobno dla każdego projektu, do zamknięcia aplikacji. Zakładka pokazuje wtedy `Unsaved changes`.
    - `project-progress.none`: po zapisaniu `None` panel mówi `Task progress is not set up for this project.` i ma `Open Step progress settings`.
    - `project-progress.copy`: po wyborze projektu fokus przechodzi na wybór adaptera.
    - `project-progress.copy-list`: po otwarciu listy fokus jest na pierwszym projekcie. Pierwszy Escape zamyka listę i oddaje fokus przyciskowi, następny zamyka ustawienia.
    - `project-progress.ssh`: projekt SSH pokazuje tylko `Step progress is not available for SSH projects.`

### Odczyt i odświeżanie

13. Bez powiązania NeKode nie uruchamia adaptera, nie czyta plików rekordów i nie obserwuje katalogów tego projektu. Wskaźniki postępu są wtedy ukryte.
14. Projekt WSL wymaga adaptera z `"wsl"` w `environments`. W przeciwnym razie `Test` i odczyt kończą się błędem `environment_unsupported` widocznym w zakładce, bez żądania do pluginu. Adapter działa na hoście i dostaje `distribution` oraz `linuxRoot`; jeśli musi wykonać komendę w projekcie WSL, uruchamia ją sam w tej dystrybucji. NeKode nie uruchamia komend Windows wewnątrz projektu WSL.
15. Proces główny obserwuje projekt z powiązaniem, gdy renderer zgłasza go jako widoczny: projekt wybrany albo rozwinięty w lewej nawigacji. Renderer zgłasza pełny zbiór widocznych projektów (`taskProgress:observe`); projekt spoza zbioru przestaje być obserwowany w ciągu 1 s.
16. Rozpoczęcie obserwacji wykonuje jeden odczyt `snapshot`. Pole `watch` z odpowiedzi wskazuje katalogi do obserwacji względem `project.root`. Zmiana w nich planuje kolejny odczyt po 300 ms ciszy; seria zmian daje jeden odczyt. Obserwacja katalogów jest odnawiana po każdym snapshocie, gdy `watch` się zmieni.
17. Odpytywanie zapasowe: co 60 s, gdy obserwacja katalogów działa; co 10 s, gdy nie działa (błąd obserwacji, katalog nieistniejący, projekt WSL przez UNC). Minimalny odstęp między odczytami to 2 s. W danym projekcie trwa najwyżej jeden odczyt; zmiany w trakcie dają jeden kolejny odczyt po jego zakończeniu.
18. Ukryte lub zminimalizowane okno wstrzymuje odczyty i odpytywanie. Pokazanie okna wykonuje jeden zaległy odczyt. Zamknięcie aplikacji zatrzymuje obserwacje i anuluje trwające żądania; procesy pluginów zatrzymuje system pluginów.
19. Błąd `transient` lub błąd protokołu jest ponawiany po 1 s, 2 s i 4 s z zachowaniem ostatniego poprawnego snapshotu bez znacznika nieaktualności. Po wyczerpaniu prób snapshot zostaje oznaczony jako nieaktualny. Błędy `config`, `runtime`, `unsupported_source`, `environment_unsupported`, `adapter_missing`, `plugin_disabled` i `plugin_unavailable` od razu oznaczają snapshot jako nieaktualny i wstrzymują automatyczne odczyty do zmiany konfiguracji, ręcznego `Test`, następnej zmiany w obserwowanych katalogach albo zmiany stanu pluginu (reguła 6b).
20. Zadanie, które znika z poprawnego snapshotu, a było widoczne w poprzednim, jest usuwane dopiero po potwierdzającym odczycie po 1 s. To chroni przed wyścigiem z przenoszeniem rekordu do archiwum.
21. Wynik odczytu, który zakończy się po zmianie powiązania, usunięciu projektu albo zakończeniu obserwacji, jest odrzucany. Wynik nigdy nie trafia do innego projektu niż ten, dla którego uruchomiono adapter.

### Wyświetlanie

22. Renderer dostaje snapshoty zdarzeniem `taskProgress:changed` i przy starcie przez `taskProgress:get(projectId)`. `chats:list` nie zwraca już postępu.
23. Dopasowanie czatu do zadania w obrębie jednego projektu, w kolejności: zapisany `taskRef` czatu, a potem pierwszy token w nazwie czatu w formacie `<LITERY>-<CYFRY>` (bez prefiksu powłoki w nawiasach). Token pasuje do zadania, gdy jest równy jego `ref` bez względu na wielkość liter, albo gdy `id` zadania jest równe tokenowi lub zaczyna się od tokenu i `-`. Przy kilku dopasowaniach wygrywa zadanie w stanie `active` lub `blocked`, potem zadanie z nowszym `updated`. Skrót `n74` i dopasowanie po całej nazwie czatu przestają działać.
24. Licznik w lewej nawigacji i pasek `TaskProgressButton` pokazują bieżący krok i łączną liczbę kroków w formacie `x/y`. Krok bieżący to krok o `currentStepId`, a bez niego pierwszy nieukończony; zadanie `completed` pokazuje ostatni krok. Etykieta dostępności i podpowiedź używają `currentLabel` zadania, jeśli jest, w przeciwnym razie etykiety kroku. `corrections` daje dopisek ` · fix:N` na pasku.
25. Nieaktualny snapshot wyświetla wskaźniki przygaszone, a etykieta dostępności i podpowiedź zaczynają się od `Out of date:` z komunikatem błędu. Zadanie z `recordState` innym niż `valid` nie pokazuje wskaźnika postępu; jego błędy są widoczne w stanie odczytu w zakładce ustawień.

### Rozwinięcie kroków aktywnej sesji

26. Przycisk postępu rozwija niemodalny panel pod całym wierszem akcji, nad główną zawartością. Wysokość panelu jest ograniczona, a jego treść przewija się wewnątrz panelu. Po `Show details` limit wysokości rośnie, żeby bieżący krok na liście stał nad przygaszoną krawędzią, ale wiersz akcji i pole terminala pozostają dostępne. Gdy to nie wystarcza, panel przewija się do tego kroku, a wiersz tytułu z `Hide details` zostaje u góry panelu [`task-progress.session-details`]. W panelu tak niskim, że pod tytułem nie zmieści się krok nad przygaszoną krawędzią, tytuł przewija się razem z treścią. Nagłówek podaje ref lub id zadania, dostępny tytuł oraz stan `Active`, `Blocked` lub `Completed`.
27. Pod tytułem panel w widoku zwartym pokazuje kolejno: blokadę, linię `Next:` z `nextAction`, gdy snapshot ją zawiera [`task-progress.selected`], i jedną linię bieżącego kroku [`task-progress.current-step`]: `Step X/Y`, krótką nazwę i pełną etykietę, gdy różni się od krótkiej, rozdzielone `·`. Nie ma osobnego nagłówka `Current step`. Pod tą linią jest połączona oś postępu: fazy w kolejności ze snapshotu, nazwa fazy nad jej kolumnami, gdy faz jest więcej niż jedna, a każdy krok to węzeł na wspólnej linii. Węzeł pokazuje ikonę stanu (ukończony: ptaszek, bieżący nieukończony: obracający się pierścień, oczekujący: numer) i skróconą nazwę pod węzłem [`task-progress.steps`]. Pusta faza ma na osi przerywany węzeł z tekstem `No steps yet`, żeby linia szła dalej. Węzeł nie pokazuje widocznego tekstu `Done`/`Pending` ani znacznika czasu checkpointu. Pełna etykieta i stan są w podpowiedzi i nazwie dostępności. Bieżący krok wskazuje `currentStepId`, a bez niego pierwszy nieukończony krok; jest wyróżniony na osi. Pierścień pozostaje nieruchomy przy włączonym ograniczeniu ruchu. Odcinek od ostatniego ukończonego kroku do bieżącego ma gradient. Zadanie `completed` i zadanie bez wskazanego kroku, którego wszystkie kroki są ukończone, nie mają bloku bieżącego kroku ani oznaczenia bieżącego kroku. Oś przewija się poziomo, gdy kolumny nie mieszczą się w panelu, a po otwarciu pokazuje bieżący krok na środku. Etykiety i stany są dostępne także bez rozróżniania kolorów.
27a. W wierszu tytułu panel ma przycisk `Show details` / `Hide details` z `aria-expanded` [`task-progress.details-button`]. Szczegóły są domyślnie zwinięte; rozwinięcie pokazuje pod spodem pełny widok opisany w regułach 38-39. `Next` nie powtarza się w szczegółach. Zwinięcie ukrywa wszystkie szczegóły, w tym czasy checkpointów, pomiary, metadane i liczniki. Przełącznik nie wywołuje odczytu ani zapisu.
28. Blokada (`Blocked:`) zostaje w widoku zwartym nad `Next:`, także bez `Show details`. W nieaktualnym snapshocie panel zachowuje ostatnie poprawne szczegóły i wyświetla pod tytułem i stanem `Out of date` z przyczyną. Otwarty panel aktualizuje się po odczycie kolejnego snapshotu dla tego samego zadania. Brak adaptera, poprawnego dopasowanego rekordu lub co najmniej jednego kroku ukrywa przycisk i panel.
29. Kliknięcie przycisku ponownie, kliknięcie poza panelem (z wyjątkiem panelu projektu w NeKode Midnight, reguła 37), `Escape`, zmiana aktywnej sesji lub dopasowanego zadania zamykają panel. Przy otwarciu klawiaturą użytkownik może przejść przez `Tab` z przycisku do przewijanej treści i dalej do elementów aplikacji. `Escape` zwraca fokus do przycisku, jeśli jest nadal dostępny; gdy fokus był w szczegółach zadania, zostaje w nich (`task-board.escape-order`, [kanban-adapter-interface](../kanban-adapter-interface/spec.md)). `aria-expanded` opisuje stan widoczności panelu, a `aria-controls` wiąże przycisk z widoczną treścią.
30. Panel korzysta z tego samego dopasowania, co wskaźnik zwarty, i z faz, kroków oraz pól opcjonalnych obecnego snapshotu. Tożsamość w obrębie sesji pozostaje oparta na `task.id`. Przeniesienie rekordu do archiwum zachowuje stan zadania ze snapshotu. Renderer wyświetla etykiety, blokery i następną akcję jako tekst. Otwieranie panelu nie wywołuje dodatkowego odczytu ani zapisu. Protokół adapterów, kanały IPC i zapisane ustawienia nie zmieniają się.

### Lista zadań projektu

31. Przycisk `Task progress` w wierszu akcji zakładki nazwanej projektem otwiera niemodalny panel z listą rekordów postępu tego projektu. Przycisk jest dostępny bez aktywnej sesji i bez powiązania `Work items`. Lista pochodzi z bieżącego `TaskProgressSnapshot` projektu i odświeża się według reguł 15-22. Otwarcie nie uruchamia dodatkowego odczytu rekordów, zapisu ani sesji.
32. Wiersz listy pokazuje `ref` lub `id`, tytuł, jeśli jest dostępny, oraz stan tekstowy. `Blocked` jest bursztynowe, a `Invalid record` ma kolor i ikonę błędu i zastępuje stan zadania [`task-progress.list`]. Lista, która nie mieści się na wysokość, przewija się sama, więc zapis obok niej jest od razu widoczny; wybór zapisu nie zmienia jej przewinięcia [`task-progress.list-scroll`]. Domyślnie lista pokazuje poprawne rekordy `active` i `blocked`. Przełącznik `Show completed` dołącza poprawne rekordy `completed`. Filtr opiera się na `state`, więc rekord `archived` w stanie `active` lub `blocked` jest nadal widoczny domyślnie. Rekordy niepoprawne i nieobsługiwane pozostają widoczne jako diagnostyka także przy wyłączonym `Show completed`.
33. Otwarcie panelu pokazuje listę bez wybranego zadania i podpowiedź `Choose a task to see its steps.`. Wybór poprawnego rekordu pokazuje jego nagłówek, blokery, następną akcję, bieżący krok, oś i szczegóły na żądanie w formie opisanej dla panelu sesji. Gdy lista i zapis stoją obok siebie, stan jest tylko na liście; w jednej kolumnie jest też pod tytułem zapisu. Zapis bez wiersza na liście (reguła 36) pokazuje stan pod tytułem w obu układach. `Archived` i blokery są przy zapisie w obu układach [`task-progress.state`]. W jednej kolumnie wybór zapisu i `Show details` przewijają panel do zapisu [`task-progress.narrow`]. Zadanie bez zapisanych kroków pokazuje `No steps recorded` i dostępne pola zadania. Jeżeli widok podaje liczbę kroków, opisuje ją jako postęp checklisty. Wybór rekordu `invalid` lub `unsupported` pokazuje przekazane `errors` jako jeden akapit, a dla `invalid` ze ścieżką kończy go zdanie `Correct <ścieżka> to see its steps.`; fragment w odwrotnych apostrofach i ścieżka mają tło i krój maszynowy. Kliknięcie ścieżki otwiera plik w karcie projektu w widoku Code od pierwszej linii, a menu kontekstowe ma `Copy path` [`task-progress.invalid`]. Bez `path` albo ze ścieżką bezwzględną lub z `..` ścieżka nie jest odnośnikiem. Jeśli adapter nie przekazał opisu, widok informuje odpowiednio o niepoprawnym rekordzie lub nieobsługiwanym formacie.
34. Widok odróżnia oczekiwanie na odczyt powiązania lub pierwszy snapshot, brak skonfigurowanego adaptera, poprawny pusty snapshot (`No work records yet. A record appears here when an agent starts a task.`, bez `Show completed`) i brak rekordów pasujących do filtra. Przy braku powiązania pokazuje skrót do `Step progress` w Project Settings tego projektu. Nieudany odczyt powiązania lub snapshotu bez wcześniejszego udanego odczytu pokazuje `Task progress could not be read.` z przyczyną. `environment_unsupported` i `unsupported_source` wskazują odpowiednio na brak obsługi środowiska lub źródła.
35. Jeśli istnieje ostatni poprawny snapshot, błąd odczytu zachowuje jego listę i szczegóły. Widok pokazuje przyczynę błędu, a dla `status: "stale"` oznacza zachowane dane jako `Out of date`. `receivedAt: null` oznacza, że nie ma wcześniejszego poprawnego odczytu. Poprawny snapshot po błędzie aktualizuje listę i usuwa komunikat. Każdy komunikat błędu odczytu ma `Try again`, które ponawia odczyt powiązania i snapshotu. W czasie ponownego odczytu fokus jest na panelu, a potem na pierwszym zapisie (bez zapisów na pierwszej dostępnej akcji), chyba że użytkownik go przeniósł [`task-progress.retry`].
36. Wybór jest związany z projektem i `task.id`. Odświeżenie, zmiana stanu lub przeniesienie rekordu do archiwum zachowują otwarte szczegóły tego samego rekordu, także gdy po zakończeniu wiersz znika przez filtr. Potwierdzone zniknięcie rekordu według reguły 20 usuwa wybór i pokazuje komunikat. Zmiana powiązania postępu czyści poprzedni wybór i dane. Zmiana projektu lub wyjście z jego zakładki zamyka panel.
37. Przycisk, przełącznik i wiersze zadań są dostępne z klawiatury. Panel zachowuje tekstowe stany i przewijaną treść w wąskim oknie. `Escape`, jawna kontrolka zamknięcia i ponowna aktywacja przycisku zamykają panel [`task-progress.close`]. Przy zamknięciu klawiaturą fokus wraca do przycisku, jeśli jest dostępny, z wyjątkiem `Escape` w szczegółach zadania z reguły 29. W NeKode Midnight panel projektu stoi nad tablicą, więc kliknięcie poza nim go nie zamyka (decyzja użytkownika 2027-01-02, NEKODE-315), a `Escape` zamyka go tylko wtedy, gdy fokus jest w panelu, na jego przycisku, na tablicy, na widoku zakładki projektu bez listy zadań lub z błędem jej odczytu, na pasku narzędzi poza polami albo gdy żaden element nie ma fokusu. Otwarte okno, menu, lewa szuflada wąskiego okna, pole poza panelem i każda inna powierzchnia, na przykład Files, komunikat tablicy i powiadomienie, zachowują swój `Escape`. W innych motywach kliknięcie poza panelem go zamyka.

37a. W obu panelach postępu i na liście zapisów dolna krawędź przygasza treść i ma strzałkę w dół, gdy treść nie mieści się na wysokość; na końcu treści jedno i drugie znika [`task-progress.more-below`]. Zakres w nazwie kroku lub zapisu, na przykład `D1-D6`, nie łamie się między wierszami [`task-progress.range`].

### Checkpointy i dostępne pomiary

38. Wspólny widok szczegółów zadania (używany w panelu aktywnej sesji i w panelu listy zadań projektu) po rozwinięciu `Show details` mieści się w ograniczonej mierze i nie rozpycha nazwy oraz stanu na przeciwne krawędzie panelu. Na szerokim panelu kroki i pomiary stoją w dwóch kolumnach. Widok pokazuje postęp checklisty jako liczbę ukończonych kroków (`Checklist progress: X/Y`, bez procentu nakładu pracy i bez ETA), gdy zadanie ma co najmniej jeden krok. Dostępne znaczniki czasu zadania (`Created`, `Updated`, `Completed`) są wyświetlane na podstawie snapshotu bez zgadywania brakujących dat. Oznaczenie archiwum (`Archived` dla `location: "archived"`) jest w nagłówku zapisu także w widoku zwartym. Stan zadania (`Active`, `Blocked`, `Completed`) jest w nagłówku panelu sesji, a w panelu projektu według reguły 33. W widoku zwartym znaczniki czasu zadania, liczniki przeglądów i poprawek, `Record activity`, lista kroków z czasami checkpointów oraz pomiary są ukryte do czasu rozwinięcia szczegółów.
39. W rozwiniętych szczegółach każdy krok ma jeden stan: `Done`, `Current` albo `Pending`. Dla każdego kroku z dopasowanym wpisem w `checkpoints` (`stepId`), widok pokazuje czas ukończenia checkpointu obok stanu kroku (z pełnym znacznikiem ISO 8601 UTC w opisie dostępnym lub podpowiedzi; czasy w szczegółach są lokalne, na przykład `Dec 5, 2026, 6:47 PM`). Krok oznaczony `Done` bez wpisu w `checkpoints` zachowuje stan `Done` bez zmyślonego czasu i pokazuje tekstowe oznaczenie braku checkpointu (`No checkpoint`), gdy zadanie ma niepełne checkpointy (część ukończonych kroków ma checkpoint albo zadanie ma inne pomiary `timing`). Wpisy `checkpoints`, których `stepId` nie odpowiada żadnemu krokowi z `phases`, są pokazywane osobno w sekcji pomiarów zamiast znikać.
40. Pole `activity` ze snapshotu (`working`, `waiting`, `idle`) jest wyświetlane w rozwiniętych szczegółach z jawnym opisem, że pochodzi z rekordu zadania (`Record activity` / `from record`), nigdy jako potwierdzenie działania procesu terminala ani osobny status zadania. Gdy `activity` ma wartość `null`, widok nie wyświetla zmyślonej aktywności.
41. Protokół snapshotu v1 zyskuje opcjonalne pole `timing` w `TaskProgressItem`: `{ entries: [{ element, kind: "work" | "wait", startedAt, endedAt, durationSeconds }], workSeconds, waitSeconds, elapsedSeconds } | null`. Brak pola lub `null` jest poprawny i normalizowany do `null` dla pełnej kompatybilności wstecznej z `NeKode work record` i zewnętrznymi adapterami v1. Walidator sprawdza niepusty `element`, `kind` z `work | wait`, poprawne znaczniki ISO 8601 UTC lub `null` dla `startedAt` i `endedAt`, nieujemną liczbę całkowitą lub `null` dla `durationSeconds` oraz sum `workSeconds`, `waitSeconds`, `elapsedSeconds`, a także odrzuca wpis z `endedAt` bez `startedAt` oraz wpis z `durationSeconds` przy braku `startedAt` lub `endedAt`.
42. Sekcja pomiarów w rozwiniętych szczegółach zadania rozróżnia tekstowo trzy stany (bez polegania wyłącznie na kolorze):
   - zakończony pomiar (`startedAt`, `endedAt` i `durationSeconds` obecne): pokazuje nazwę elementu, rodzaj (`Work` lub `Wait`) oraz zmierzony czas trwania;
   - trwający przedział (`startedAt` obecny, `endedAt` równe `null`): pokazuje nazwę elementu, rodzaj (`Work` lub `Wait`), etykietę `Ongoing` oraz czas rozpoczęcia, bez wyliczania zakończonego czasu trwania;
   - brak pomiaru (`timing` równe `null`, pusta lista `entries` albo wpis bez czasów): pokazuje jawny tekst `No timing measurements recorded` (lub `Not measured` dla niepełnego wpisu/sumy) zamiast przedstawiać brak danych jako `0s`.
43. Adapter `Agent Harness` (zmieniając regułę 32 w `docs/features/work-record-progress/spec.md`) mapuje z `task-status --json`: `createdAt` z `timing.created`, `completedAt` z `timing.completed`, `reviews` jako liczbę wpisów `timing.entries` o `element` równym `review` lub zaczynającym się od `review:`, `corrections` jako liczbę wpisów `timing.entries` o `element` równym `correction` lub zaczynającym się od `correction:`, oraz `timing` z `timing.entries` i sum. Gdy brak zamkniętego wpisu rodzaju `work` lub `wait`, odpowiadająca suma (`workSeconds` / `waitSeconds`) ma wartość `null` zamiast `0`. Gdy brak wpisów `entries` i brak `created`/`completed`, `timing` ma wartość `null`. Adapter przekazuje odkryte ścieżki `.agents/tasks/*/task.md` i `.agents/tasks/archive/*/task.md` do `python .agents/scripts/task-status --json`, zachowując zakończone zarchiwizowane rekordy w snapshocie. Dla rozpoznawanych etykiet kroków workflow adapter dostarcza opcjonalne `shortLabel`: `Inspect the repository...` używa nazwy fazy lub `Intake`, `Write the <X>` skraca do `<X>`, `Obtain ... approval` do `Approval`, `Stage N: ...` do `Stage N` z opcjonalnym tekstem w nawiasie z etykiety, a `Prepare closure...` do `Closure`. Dla pozostałych etykiet pole jest pomijane.
44. Widok nie zakłada szkieletu faz `development`: poprawnie wyświetla dowolne nazwy faz i kroków z `feature`, `refactor`, `analysis`, `debug`, `review`, starszych schematów z niepełnymi lub brakującymi pomiarami, rekordów wznowionych (`reopened`), zarchiwizowanych niezakończonych (`location: "archived"`, `state: "active" | "blocked"`), zakończonych i zarchiwizowanych oraz rekordów `invalid` i `unsupported`. Gdy krok nie ma `shortLabel`, widok zwarty używa skróconej etykiety wyliczonej z `label`, a pełną etykietę zachowuje w podpowiedzi, nazwie dostępności i bloku bieżącego kroku.
45. `taskProgress:refresh(projectId)` zdejmuje wstrzymanie z reguły 19 i zleca jeden odczyt obserwowanego projektu z zachowaniem single-flight i odstępu 2 s (reguła 17). Zlecony w czasie trwającego odczytu następuje po nim także wtedy, gdy ten odczyt kończy się wstrzymaniem. Zwraca `true`, gdy odczyt jest zlecony, a `false`, gdy projekt nie jest obserwowany lub nie ma powiązania. Nieznany projekt daje `not_found`.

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

- Wymagane: `id` (1-120 znaków), `state` (`active | blocked | completed`), `location` (`live | archived`), `recordState` (`valid | invalid | unsupported`), `phases` (może być puste przy `recordState` innym niż `valid`). Każdy krok fazy ma `id`, `label` i `done`; opcjonalne `shortLabel` to niepusty tekst używany jako skrócona nazwa kroku w widoku zwartym. Brak lub `null` oznacza fallback renderera do `label`.
- Opcjonalne: `ref`, `title`, `errors` (lista tekstów), `activity` (`working | waiting | idle`), `currentStepId` (musi wskazywać istniejący krok), `currentLabel` (do 40 znaków), `corrections`, `reviews` (liczby nieujemne), `nextAction`, `blockers` (tekst, `null` oznacza brak), znaczniki czasu ISO 8601 UTC (`createdAt`, `updatedAt`, `completedAt`), `checkpoints`, `timing` (`{ entries, workSeconds, waitSeconds, elapsedSeconds } | null`, domyślnie `null`), `path` (względna, tylko informacyjna).
- `watch[].path` jest względna, bez `..` i bez ścieżek bezwzględnych; ścieżka wychodząca poza `project.root` unieważnia snapshot. Najwyżej 8 wpisów.
- Nieznane pola są ignorowane. Brak wymaganego pola, zły typ albo niespójność (`currentStepId` bez kroku) unieważnia snapshot jako błąd protokołu.

### Model w renderer

`TaskProgressSnapshot { projectId, adapterId, status: "ok" | "stale", tasks: TaskProgressItem[], receivedAt: string | null, error?: { code, message } }`. `TaskProgressItem` odpowiada zadaniu ze snapshotu po walidacji. `SessionTaskProgress` jest wyliczany z `TaskProgressItem` po stronie renderera do zasilenia istniejących komponentów.

### IPC

- `taskProgress:adaptersList()` → `{ adapters, warnings }`. `TaskProgressAdapterInfo` dostaje pola `enabled: boolean` i `running: boolean` z systemu pluginów; pozostałe pola bez zmian.
- `taskProgress:getBinding(projectId)` → `{ adapterId | null, config }`.
- `taskProgress:saveBinding(projectId, adapterId | null, config)`.
- `taskProgress:test(projectId, adapterId, config)` → `{ summary }` albo typowany błąd.
- `taskProgress:observe(projectIds[])`.
- `taskProgress:get(projectId)` → `TaskProgressSnapshot | null`.
- `taskProgress:refresh(projectId)` → `boolean` (reguła 45).
- Zdarzenie `taskProgress:changed` z `TaskProgressSnapshot` (albo `{ projectId, cleared: true }`).

### Trwałość

Klucze `app_state`: `project.taskProgressAdapter:<projectId>`, `project.taskProgressConfig:<projectId>` (JSON). Bez migracji schematu. Snapshoty tylko w pamięci.

### Dokumentacja dla autorów adapterów

`plugins/task-progress-example/` zawiera nieshipowany przykładowy plugin task-progress (czyta jeden plik JSON w formacie snapshotu, środowiska `local` i `wsl`, pole `path`), działający bez budowania (`node index.cjs`), oraz `README.md` z opisem metod `taskProgress/test` i `taskProgress/snapshot`, sekcji `taskProgress` manifestu, kodów błędów w `data.code`, obsługi `$/cancelRequest`, przykładami oraz instalacją przez App settings > `Plugins` > `Install plugin…` i włączeniem pluginu. README opisuje migrację jednorazowego `adapter.json` na `plugin.json`. `docs/features/plugin-system/authoring.md` odsyła do tego przykładu dla domeny task-progress. Katalog `adapters/task-progress-example/` znika.

## Edge cases

- Adapter zapisany w powiązaniu, a nieobecny wśród pluginów: błąd `adapter_missing`, snapshot nieaktualny, zakładka pokazuje id brakującego adaptera; dla id jednorazowego adaptera użytkownika komunikat jest komunikatem migracji.
- Plugin wyłączony w trakcie odczytu: odczyt anulowany bez widocznego stanu, następny odczyt daje `plugin_disabled`.
- Plugin ulega awarii w trakcie żądania: `protocol` z ponawianiem (reguła 19); po restarcie pluginu odczyt wraca bez akcji użytkownika, a po statusie `Crashed` daje `plugin_unavailable`.
- Dwa projekty powiązane z tym samym pluginem: równoległe żądania jednego procesu; wynik trafia wyłącznie do projektu, dla którego wysłano żądanie.
- Katalog z `watch` nie istnieje: odpytywanie co 10 s; utworzenie katalogu wznawia obserwację przy następnym snapshocie.
- Projekt WSL przez UNC: obserwacja katalogów może nie zgłaszać zmian, więc działa odpytywanie co 10 s.
- Bardzo częste zmiany (agent zapisuje rekord wiele razy na sekundę): najwyżej jeden odczyt na 2 s na projekt.
- Dwa czaty dopasowane do tego samego zadania pokazują ten sam postęp.
- Zmiana nazwy katalogu zadania przy tym samym `id`: to samo zadanie.
- Usunięcie projektu w trakcie odczytu: wynik odrzucony, proces zabity, brak zdarzenia dla usuniętego projektu.
- Snapshot z setkami zadań lub ścieżkami z Unicode i spacjami: obsługiwane do limitu 10 MB. W adapterze `Agent Harness` przekazywanie jawnych ścieżek w argv podlega limitowi długości linii poleceń systemu operacyjnego (na Windows około 32 KB); przekroczenie limitu kończy się jawnym typowanym błędem `runtime` zamiast cichego obcięcia listy.

## Errors

Typowane kody w `TaskProgressSnapshot.error` i w wyniku `Test`: `adapter_missing`, `plugin_disabled` (plugin wyłączony w App settings > `Plugins`), `plugin_unavailable` (plugin włączony, ale nie działa: `Error`, `Crashed`, nieudany start), `environment_unsupported`, `timeout`, `protocol` oraz kody adaptera `config`, `runtime`, `unsupported_source`, `transient`, `internal`. Komunikat zawiera id adaptera i akcję; końcówka stderr jest widoczna tylko w statusie pluginu w App settings > `Plugins`. Kod `spawn` znika z kontraktu: uruchomienie procesu należy do systemu pluginów i kończy się `plugin_unavailable`. Żaden błąd nie jest połykany: każdy kończy się stanem widocznym w zakładce, a przy istniejącym snapshocie także znacznikiem nieaktualności na wskaźnikach. Nie ma cichego powrotu do odczytu plików przez NeKode.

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
10. `plugins/task-progress-example/README.md` opisuje metody, sekcję `taskProgress`, błędy i instalację przez `Install plugin…`; przykładowy plugin po instalacji i włączeniu przechodzi `Test` i `snapshot` w aplikacji.
11. Dwa adaptery dostarczane z aplikacją są dostępne jako pluginy bez instalacji; poprawne nadpisanie użytkownika wygrywa, niepoprawne nie ukrywa adaptera.
12. Lokalny work record zasila Resume i Step progress; niepoprawny blok ukrywa tylko wskaźnik, a Test wyjaśnia powód.
13. Zakładka nie ma kontrolek tworzenia szablonów; oba adaptery są pakowane jako pluginy i obsługują tylko local.
14. Powiązanie z wyłączonym pluginem pokazuje `plugin_disabled` z instrukcją włączenia; włączenie pluginu w App settings > `Plugins` przywraca wskaźniki obserwowanego projektu bez ręcznego `Test`, z tymi samymi danymi co przed migracją.
15. W `src/` nie ma hosta procesu na żądanie ani parsera `adapter.json` dla task-progress; jednorazowy adapter w `<userData>/task-progress-adapters` nie startuje, a zakładka pokazuje dla niego komunikat migracji.
16. Anulowanie odczytu (zmiana powiązania, zwinięcie, usunięcie projektu) wysyła `$/cancelRequest`, nie restartuje pluginu, a spóźniona odpowiedź jest ignorowana.

### Panel aktywnej sesji (NEKODE-82, etap 1)

- Kliknięcie i aktywacja klawiaturą przycisku postępu pokazują blok bieżącego kroku, połączoną oś faz i kroków oraz `Show details`; szczegóły są domyślnie zwinięte, a po rozwinięciu pokazują checklistę, stany tekstowe, checkpointy, pomiary, metadane i liczniki. Drugie kliknięcie, kliknięcie poza panelem i `Escape` zamykają go.
- Panel odróżnia nieaktualny snapshot od bieżącego. Odświeżenie danych tego samego zadania od razu aktualizuje treść. Zmiana sesji lub dopasowanego zadania zamyka panel.
- Długi plan w wąskim oknie mieści się w przewijanym panelu, oś kroków przewija się poziomo, gdy kolumny nie mieszczą się w szerokości, a aplikacja zachowuje dostęp do terminala.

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

- Test w rendererze otwiera panel z wiersza akcji na podstawie snapshotu z wieloma fazami i sprawdza blok bieżącego kroku, połączoną oś faz i kroków oraz domyślnie zwinięte szczegóły. W widoku zwartym nie ma widocznych tekstów `Done`/`Pending` ani czasów checkpointów; `Show details` rozwija statusy tekstowe, czasy checkpointów, pomiary, metadane i liczniki. Dane testowe zawierają nieukończony krok przed bieżącym oraz ukończony krok po nim, żeby odróżnić statusy ze snapshotu od statusów wyliczonych z pozycji. Test obejmuje również stan zadania, następną akcję, blokery oraz użycie `shortLabel` i fallbacku skróconej etykiety.
- Test interakcji sprawdza klawiaturę, `aria-expanded` przycisku postępu i `Show details`, domknięcie i powrót fokusu po `Escape`. Test zmiany snapshotu i sesji sprawdza odświeżenie otwartej treści, przyczynę nieaktualności i brak przecieku szczegółów między sesjami.
- Próba w aplikacji potwierdza, że panel rozwija się pod wierszem akcji, pokazuje połączoną oś i szczegóły z rzeczywistego odczytu adaptera po użyciu `Show details` i pozostawia terminal dostępny. W wąskim oknie sprawdza poziome przewijanie osi, a w niskim pionowe przewijanie panelu. Dowodem jest polecenie, wynik i widok panelu.

### Lista zadań projektu (NEKODE-82, etap 2)

- Testy renderera przechodzą przez wejście z zakładki projektu. Sprawdzają domyślną listę i filtr, wybór różnych rekordów, stany kroków ze snapshotu, poprawny rekord bez kroków, diagnostykę rekordów oraz rozróżnienie stanów odczytu z reguł 34-35.
- Test odświeżania pokrywa zmianę stanu i archiwizację bez utraty wybranych szczegółów, potwierdzone zniknięcie rekordu, czyszczenie po zmianie adaptera oraz izolację projektów z tym samym `task.id`. Test klawiatury sprawdza wejście, wybór i powrót fokusu po `Escape`.
- Próba w Electronie otwiera listę w projekcie bez sesji, wybiera rekordy wbudowanego adaptera, pokazuje filtr i zmianę treści po zapisaniu work recordu. Dowodem jest polecenie, wynik i widok listy ze szczegółami.

### Checkpointy i dostępne pomiary (NEKODE-82, etap 3)

- Walidacja snapshotu (`snapshot.test.ts`): poprawne `timing` z wpisami zamkniętymi i otwartym przedziałem (`endedAt: null`, `durationSeconds: null`), brak `timing` lub `timing: null`, odrzucenie `endedAt` bez `startedAt`, ujemnych sekund, `durationSeconds` bez obu granic oraz złych znaczników UTC.
- Adapter `Agent Harness`: mapowanie `createdAt`, `completedAt`, `reviews`, `corrections`, `checkpoints` i `timing` (w tym `workSeconds: null` / `waitSeconds: null` przy braku zamkniętych wpisów danego rodzaju oraz otwarty przedział `endedAt: null`), odkrywanie rekordów z `.agents/tasks/` i `.agents/tasks/archive/` bez parsowania treści, pusty snapshot przy braku rekordów, odrzucenie symlinków/junctions oraz regresja `NeKode work record` (brak `timing`).
- Renderer (panel aktywnej sesji i panel listy zadań projektu): postęp checklisty `X/Y`, checkpointy dopasowane do kroków i niezmapowane, częściowe checkpointy (krok `Done` z `No checkpoint`), rozróżnienie zakończonych pomiarów, trwającego przedziału (`Ongoing` z czasem startu) i braku pomiarów (`No timing measurements recorded`), wskazówka `activity` z opisem pochodzenia z rekordu, obsługa nie-development `intent` (`analysis`/`debug`/`review`), `archived-active`, `reopened`, `invalid` i `unsupported`, bez polegania wyłącznie na kolorze.
- Próba integracyjna w Electronie z wbudowanym adapterem `Agent Harness` na rzeczywistym projekcie fixture z `task-status`: przejście jednego zadania przez aktywną pracę (z otwartym przedziałem) -> blokadę (`blocked`) -> wznowienie -> zakończenie i archiwizację bez utraty tożsamości i wybranego widoku, wraz z rekordem nie-development (`analysis`/`debug`), rekordem z niepełnymi pomiarami, `archived-active` oraz rekordem `invalid`/`unsupported`. Dowodem jest polecenie, kod wyjścia, wersja harnessu i zrzut widoku.

### Panel Task progress według makiety (NEKODE-279)

- Renderer: każda reguła `task-progress.*` cytowana wyżej ma asercję w teście panelu projektu, a wspólne reguły także w teście panelu sesji. Ponowienie sprawdza fokus w czasie odczytu, po nim i po przeniesieniu przez użytkownika. Rekord niepoprawny sprawdza otwarcie pliku w Code, `Copy path` i niebezpieczną ścieżkę.
- `taskProgress:refresh`: zdjęcie wstrzymania, single-flight, odstęp 2 s, `false` bez obserwacji, walidacja argumentu i trasa preload.
- Próba w Electronie: przygaszona krawędź, wysokość panelu sesji, układ jednokolumnowy i przewinięcie do zapisu.

### Adaptery i wskaźniki zwarte

- Manifest: sekcja `taskProgress` poprawna, bez capability `task-progress`, nieznane pole sekcji, nieznany typ pola (w tym `directory`), `select` bez `options`, duplikat klucza, `environments`, domyślne wartości przy braku sekcji, API 1-2 odrzuca sekcję.
- Klient domeny (zastępuje testy hosta): sukces obu metod, błąd JSON-RPC z każdym `data.code`, błąd bez `data.code`, wynik niebędący obiektem, nieznana metoda, timeout 15 s z `$/cancelRequest`, anulowanie bez restartu i z ignorowaną spóźnioną odpowiedzią, `plugin_disabled` bez żądania, `plugin_unavailable`, oczekiwanie na start, `adapter_missing` z komunikatem migracji, ponowny odczyt po zmianie stanu pluginu (reguła 6b).
- Pluginy dołączone: dotychczasowe testy mapowania `Agent Harness` i `NeKode work record` przechodzą przez JSON-RPC na prawdziwym procesie pluginu, w tym anulowanie zabijające `task-status`. Mapowanie `Agent Harness` pokrywa `shortLabel` dla etykiet workflow (`Write the specification` → `Specification`, `Obtain plan approval` → `Approval`, `Inspect the repository...` → nazwa fazy lub `Intake`, `Stage 1: ... (Local)` → `Stage 1 (Local)`, `Prepare closure...` → `Closure`) i pomija pole dla nierozpoznanej etykiety.
- Walidacja snapshotu: wymagane pola, typy, duplikat `id`, `currentStepId` bez kroku, `watch` poza projektem, nieznane pola ignorowane, opcjonalny `shortLabel` kroku (niepusty tekst, brak lub `null`, odrzucenie pustego tekstu i złego typu).
- Renderer: zwarty widok pokazuje blok bieżącego kroku i połączoną oś węzłów bez widocznych `Done`/`Pending` i czasów, a `Show details` rozwija pełne szczegóły; `shortLabel` jest używany, gdy jest obecny, a bez niego widok pokazuje skróconą etykietę z pełną w podpowiedzi.
- Harmonogram: debounce serii zmian, single-flight z jednym odczytem następczym, minimalny odstęp, odpytywanie 60 s i 10 s, pauza okna, ponawianie `transient`, wstrzymanie po błędach konfiguracji, potwierdzenie zniknięcia zadania, odrzucenie spóźnionych wyników, sprzątanie przy zmianie powiązania, zwinięciu i usunięciu projektu.
- Dopasowanie czatu: `taskRef`, token w nazwie z prefiksem powłoki, granica `-` (`NEKODE-8` nie pasuje do `nekode-81-x`), wybór przy kilku dopasowaniach, brak dopasowania.
- Renderer: zakładka ustawień (wybór, `Test`, `Save`, `None`, kopiowanie, pusta lista adapterów, stan odczytu), wskaźniki z nowego modelu, znacznik nieaktualności, brak wskaźnika bez powiązania i przy `recordState` innym niż `valid`.
- Integracja: przykładowy plugin uruchamiany jako prawdziwy proces przez `PluginService` i `TaskProgressService`. Gdy zmienna `NEKODE_TASK_PROGRESS_ADAPTER_DIR` wskazuje katalog zewnętrznego pluginu task-progress, test integracyjny uruchamia go na rekordach z fixture (w tym rekord zarchiwizowany i zakończony); bez zmiennej test jest pomijany z jawnym komunikatem.
- Regresja: istniejące testy `TaskProgressButton` i `LeftNavigation` zachowują wygląd i etykiety dostępności.

## Relevant SDD / ADR

- [docs/architecture/project-environment-adapters.md](../../architecture/project-environment-adapters.md) (granica WSL).
- [docs/architecture/sdd.md](../../architecture/sdd.md).
- Wzorzec protokołu: [kanban-adapter-interface](../kanban-adapter-interface/spec.md) Behaviour 1-8.
