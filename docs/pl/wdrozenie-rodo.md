# Wdrożenie Mike w polskiej kancelarii: RODO i tajemnica zawodowa

Lista kontrolna konfiguracji dla kancelarii adwokackiej lub radcowskiej.
Mechanizm opisuje [Data policy](../data-policy.md). Ten dokument opisuje
techniczne zabezpieczenia i nie zastępuje opinii prawnej, DPIA ani decyzji
inspektora ochrony danych.

## Etap 0: konfiguracja przed pierwszym dokumentem klienta

### 1. Hosting w UE, najlepiej w Polsce

- Uruchom pełny stos z `docker-compose.yml` (Mike, Supabase, RustFS) na
  serwerze kancelarii albo u dostawcy z centrum danych w Polsce lub UE.
  Baza danych, pliki i kopie zapasowe zostają wtedy u tego dostawcy.
- Jeśli korzystasz z zarządzanych usług (Supabase Cloud, Cloudflare R2), wybierz
  region UE i podpisz z każdym dostawcą umowę powierzenia (art. 28 RODO).
  Dostawcy z USA podlegają CLOUD Act także w regionie UE. Uwzględnij to w ocenie
  skutków transferu (TIA).
- Zmień wszystkie lokalne hasła i sekrety z przykładów (`openssl rand -hex 32`).

### 2. Wyłącz raporty błędów do projektu Mike

Domyślnie raporty błędów, oczyszczone z treści dokumentów, trafiają do Sentry
autorów projektu. W `.env` (Compose) oraz `backend/.env`:

```bash
SENTRY_DISABLED=true
```

Alternatywa: własny Sentry w regionie UE (`SENTRY_DSN`, `FRONTEND_SENTRY_DSN`).

### 3. Polityka modeli: tylko UE i modele lokalne

Przykład dla `backend/.env`. Claude przez Amazon Bedrock we Frankfurcie,
Azure OpenAI z zasobem w regionie UE, modele lokalne w Ollamie:

```bash
MODEL_PROVIDERS_ALLOWED=bedrock,azure,ollama
MODEL_REGIONS_ALLOWED=eu-*
MODEL_ENDPOINT_HOSTS_ALLOWED=kancelaria.openai.azure.com
WEB_SEARCH_DISABLED=true

AWS_BEARER_TOKEN_BEDROCK=...
BEDROCK_AWS_REGION=eu-central-1
AZURE_API_KEY=...
AZURE_OPENAI_ENDPOINT=kancelaria        # zasób utworzony w regionie UE (np. Sweden Central)
OLLAMA_BASE_URL=http://ollama:11434/v1  # Ollama w sieci kancelarii
```

- Na Bedrocku wybieraj modele z prefiksem `eu.` (profil UE) albo bez prefiksu.
  Profile `global.` i `us.` są blokowane.
- Azure: wdrożenia zakładaj jako *Data Zone EU* albo regionalne w UE.
  Mike nie sprawdzi regionu zasobu Azure. Sprawdza tylko, czy host jest na
  liście `MODEL_ENDPOINT_HOSTS_ALLOWED`.
- Mistral AI (przetwarzanie w UE) możesz dopuścić, dopisując `mistral` do
  `MODEL_PROVIDERS_ALLOWED`. To Twoja deklaracja na podstawie umowy z dostawcą.
  Mike zaloguje ostrzeżenie, że nie może zweryfikować regionu.
- Z każdym dostawcą modeli podpisz DPA i, jeśli to możliwe, umowę o zerowej
  retencji danych (ZDR). Wyłącz u dostawcy wykorzystywanie danych do trenowania.

Po restarcie backend wypisze ostrzeżenia `[data-policy]`, jeśli w konfiguracji
czegoś brakuje. Pusta lista ostrzeżeń oznacza spójną politykę.

### 4. Modele lokalne do spraw najwrażliwszych

Zainstaluj Ollamę na serwerze kancelarii i pobierz polski model, np. **Bielik**
(SpeakLeash) lub **PLLuM**. Dokładną nazwę i tag sprawdź w bibliotece Ollamy.
Nie używaj modeli z tagiem `cloud`: działają na serwerach Ollamy i Mike je
blokuje.

### 5. Konektory i wyszukiwanie

- `WEB_SEARCH_DISABLED=true` blokuje wyszukiwanie i czytanie stron w całym
  wdrożeniu. Zapytanie do wyszukiwarki zawiera fakty sprawy.
- Nie instaluj konektorów (Slack, Google, MCP), których kancelaria nie
  potrzebuje. Instalowane ustaw jako *Read-only* albo z zatwierdzaniem zapisu
  (Settings → Connectors → Manage).

## Etap 1: przestrzenie robocze z poziomem poufności

1. Utwórz osobną organizację (przestrzeń roboczą), np. „Sprawy objęte
   ścisłą tajemnicą”.
2. W tej przestrzeni otwórz **Settings → Features → Data protection** i włącz
   **Keep work on local models**.
3. Każda praca w tej przestrzeni (czat, projekty, przegląd tabelaryczny,
   playbooki, dodatek do Worda) korzysta wtedy wyłącznie z modeli lokalnych.
   Wyszukiwanie, CourtListener i konektory są tam wyłączone. Jeśli ustawienia
   nie da się odczytać, praca się nie wykona, zamiast trafić do chmury.
4. Admin może tryb włączyć, ale wyłączyć go może tylko właściciel organizacji.
   Każda zmiana trafia do dziennika audytu.

Pozostałe sprawy prowadź w zwykłej przestrzeni organizacji. Tam obowiązuje
polityka wdrożenia z etapu 0 (np. Bedrock w UE).

## Etap 2: pseudonimizacja identyfikatorów

Dla spraw prowadzonych na modelach w chmurze możesz ograniczyć to, co trafia do
dostawcy modelu. Przed wysłaniem zapytania Mike zastępuje identyfikatory
tokenami, a w odpowiedzi przywraca prawdziwe wartości:

- PESEL → `[PESEL_1]`, NIP → `[NIP_1]`, REGON, KRS, numer rachunku (NRB/IBAN),
  numer dowodu osobistego, paszportu, księgi wieczystej, adres e-mail i numer
  telefonu.
- Numery z cyfrą kontrolną (PESEL, NIP, REGON, rachunek, dowód, KW) są
  rozpoznawane po sumie kontrolnej, więc zwykła liczba rzadko zostanie wzięta
  za identyfikator. KRS, paszport, 9-cyfrowy REGON i telefon bez `+48` muszą
  mieć przed sobą etykietę („KRS”, „paszport”, „REGON”, „tel.”).

Włączenie:

- dla całego wdrożenia: `PSEUDONYMIZE_IDENTIFIERS=true` w `backend/.env`;
- dla jednej przestrzeni roboczej: **Settings → Features → Data protection →
  Pseudonymize identifiers**. Wyłączyć może tylko właściciel organizacji.

Narzędzia Mike (wyszukiwanie w dokumentach, edycja umowy) działają na
prawdziwych wartościach. Wyszukiwarka internetowa i CourtListener dostają
tokeny, nie identyfikatory. Mapowanie istnieje tylko w pamięci na czas jednego
zapytania i nie jest nigdzie zapisywane. W dzienniku audytu tura ma pole
`detail.identifiers_pseudonymized: true`.

Ograniczenia, które trzeba uwzględnić w DPIA:

- Imiona i nazwiska, adresy, daty i okoliczności sprawy nadal trafiają do
  modelu. To pseudonimizacja w rozumieniu art. 4 pkt 5 RODO, nie
  anonimizacja: dane pozostają danymi osobowymi.
- Pseudonimizacja wspiera minimalizację danych (art. 5 ust. 1 lit. c, art. 25
  RODO), ale nie zastępuje umowy powierzenia, polityki regionów z etapu 0 ani
  przestrzeni „tylko modele lokalne” dla spraw objętych ścisłą tajemnicą.

Istniejące wdrożenie musi wykonać migrację
`backend/migrations/20261206_02_org_data_policy_pseudonymize.sql`.

## Etap 3: polskie źródła prawa

`POLISH_LEGAL_SOURCES=true` w `backend/.env` daje asystentowi dostęp do:

- aktów prawnych z bazy ELI Sejmu (to samo źródło co ISAP): wyszukiwanie po
  tytule, stan prawny (najnowszy tekst jednolity i nowelizacje, które
  wchodzą w życie po nim, także przyszłe), treść artykułu i wyszukiwanie w
  akcie;
- orzeczeń z SAOS: wyszukiwanie po treści lub sygnaturze, odczyt orzeczenia.

Asystent ma sprawdzać stan prawny przed powołaniem przepisu, cytować tekst
jednolity z Dz.U., potwierdzać sygnaturę przed jej przytoczeniem i podawać
link do źródła.

Ograniczenia:

- SAOS zawiera aktualne orzeczenia sądów powszechnych. Orzeczenia SN kończą
  się w połowie 2016 r., TK w 2015 r., a KIO w 2018 r. Orzeczeń sądów
  administracyjnych nie ma wcale. Brak wyniku nie znaczy, że orzeczenie nie
  istnieje.
- Tekst ujednolicony Kancelarii Sejmu nie jest publikacją urzędową.
  Asystent go cytuje, ale powołuje tekst jednolity.

Zapytanie do ELI i SAOS zawiera szukane słowa, więc narzędzia nie działają w
przestrzeni „tylko modele lokalne”. Przy włączonej pseudonimizacji dostają
tokeny, nie identyfikatory. Szczegóły:
[Polish legal sources](../polish-legal-sources.md).

### Rejestry: KRS i biała lista VAT

`POLISH_REGISTRIES=true` (niezależnie od źródeł prawa) daje asystentowi:

- odpis z KRS: dane podmiotu, sposób reprezentacji, organy według funkcji,
  prokura, kapitał, ostatnie złożone sprawozdanie finansowe, wzmianki z
  działów 4 i 6 (zaległości, egzekucja, likwidacja, upadłość, połączenia);
  z parametrem `as_of` stan po ostatnim wpisie dokonanym do wskazanego dnia,
  np. sposób reprezentacji w dniu podpisania umowy;
- białą listę podatników VAT na wskazany dzień: status VAT, daty i podstawy
  wykreślenia lub odmowy rejestracji, rachunki, a dla pary NIP i rachunek
  odpowiedź, czy rachunek jest w wykazie (także rachunki wirtualne).
  Asystent podaje `request_id` jako dowód sprawdzenia.

Ograniczenia:

- Otwarte API KRS maskuje imiona, nazwiska i PESEL osób fizycznych. Asystent
  podaje członków organów tylko według funkcji i odsyła do odpisu z
  wyszukiwarki KRS.
- Wpis w KRS często tylko ujawnia zmianę (np. powołanie członka zarządu
  działa od uchwały), więc asystent wskazuje numery i daty wpisów, na których
  się opiera.
- Biała lista stoi za zabezpieczeniem antybotowym. W testach z centrum
  danych odpowiadała na pierwsze zapytania, a po krótkiej serii blokowała
  sieć na pewien czas. Gdy lista odmówi, asystent mówi, że nie mógł jej
  sprawdzić, i podaje adres wyszukiwarki MF, a backend przez 5 minut nie
  pyta jej ponownie. Sprawdź działanie z sieci, w której stoi wdrożenie.
- CRBR, KRZ i REGON (GUS) nie są jeszcze obsługiwane.

Zapytanie do rejestru zawiera numer KRS, NIP, REGON lub rachunek, więc
narzędzia nie działają w przestrzeni „tylko modele lokalne”. Przy włączonej
pseudonimizacji dostają prawdziwy numer (token nic rejestrowi nie mówi), a
odpowiedź rejestru jest pseudonimizowana przed wysłaniem do modelu.
Szczegóły: [Polish public registers](../polish-registries.md).

## Rozliczalność

- Każda tura czatu ma w dzienniku audytu (`chat.message`) pole
  `detail.model_destination`, np. `bedrock:eu-central-1` lub `ollama:local`.
  Pokazuje ono, gdzie przetworzono materiał. Pole
  `detail.identifiers_pseudonymized` mówi, czy identyfikatory zastąpiono
  tokenami.
- Eksport projektu z hashami SHA-256 i opcjonalnym podpisem manifestu
  ([tamper-evident exports](../tamper-evident-exports.md)) dokumentuje
  integralność akt.

## Dokumenty organizacyjne do przygotowania

- DPIA (art. 35 RODO) dla przetwarzania z użyciem AI.
- Rejestr czynności przetwarzania z wpisem o Mike i każdym podmiocie
  przetwarzającym.
- Umowy powierzenia: hosting, dostawcy modeli, ewentualnie Sentry i konektory.
- Wewnętrzna polityka korzystania z AI: weryfikacja przez prawnika, zakaz
  prywatnych kont i kluczy, zasady wyboru przestrzeni roboczej.
- Informacja dla klientów o korzystaniu z narzędzi AI i podmiotów
  przetwarzających.
- Szkolenie z kompetencji w zakresie AI (art. 4 AI Act).
- Okresy retencji zgodne z przepisami korporacyjnymi i AML, w tym ustawienia
  offboardingu organizacji ([organization offboarding](../organization-offboarding.md)).
