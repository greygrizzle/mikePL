# SharePoint i OneDrive: rejestracja aplikacji w Entra ID

Instrukcja dla administratora Microsoft 365 kancelarii. Po jej wykonaniu każdy
prawnik może w Mike połączyć własne konto Microsoft 365 (**Ustawienia >
Konektory > SharePoint**), a asystent wyszukuje i czyta pliki z witryn
SharePoint oraz z OneDrive tej osoby. Konektor tylko czyta: nie tworzy, nie
zmienia i nie usuwa plików. Widzi wyłącznie to, co dana osoba może otworzyć w
Microsoft 365, więc obowiązują dotychczasowe uprawnienia do witryn, bibliotek i
folderów (w tym chińskie mury między sprawami).

Opis techniczny po angielsku: [../sharepoint.md](../sharepoint.md).

## Czego potrzebujesz

- Roli co najmniej **Application Developer** (rejestracja aplikacji) oraz
  **Cloud Application Administrator** lub **Global Administrator** (zgoda
  administratora).
- Publicznego adresu API Mike (`API_PUBLIC_URL`), np.
  `https://mike.kancelaria.pl/api`.
- Dostępu do pliku `backend/.env` na serwerze Mike.

## Krok 1. Rejestracja aplikacji

1. Zaloguj się do <https://entra.microsoft.com>.
2. Przejdź do **Tożsamość > Aplikacje > Rejestracje aplikacji > Nowa
   rejestracja** (*Identity > Applications > App registrations > New
   registration*).
3. Nazwa: np. `Mike – asystent kancelarii`.
4. Obsługiwane typy kont: **Tylko konta w tym katalogu organizacyjnym**
   (*single tenant*). Nie wybieraj opcji wielodostępnych: Mike i tak ich nie
   przyjmie.
5. Identyfikator URI przekierowania: platforma **Sieć Web** (*Web*), adres:

   ```
   <API_PUBLIC_URL>/user/integrations/sharepoint/oauth/callback
   ```

   Przykład: `https://mike.kancelaria.pl/api/user/integrations/sharepoint/oauth/callback`.
   Dokładny adres pokazuje karta SharePoint w Mike, dopóki konektor nie jest
   skonfigurowany.
6. Kliknij **Zarejestruj**. Ze strony **Przegląd** zanotuj:
   - **Identyfikator aplikacji (klienta)**,
   - **Identyfikator katalogu (dzierżawy)**, czyli GUID w rodzaju
     `11111111-2222-3333-4444-555555555555`.

## Krok 2. Uprawnienia

1. **Uprawnienia interfejsu API > Dodaj uprawnienie > Microsoft Graph >
   Uprawnienia delegowane**.
2. Zaznacz `Files.Read.All` i `Sites.Read.All`. Uprawnienia `openid`,
   `profile`, `email` i `offline_access` Mike dopisuje sam przy logowaniu.
3. Nie dodawaj uprawnień aplikacji (*Application permissions*) ani uprawnień
   zapisu (`*.ReadWrite.*`). Konektor działa wyłącznie w imieniu zalogowanej
   osoby.
4. Kliknij **Udziel zgody administratora dla <kancelaria>**. Bez tego
   prawnicy zobaczą prośbę o zgodę administratora, jeśli dzierżawa nie pozwala
   użytkownikom samodzielnie zatwierdzać aplikacji (to zalecane ustawienie).

## Krok 3. Klucz tajny klienta

1. **Certyfikaty i wpisy tajne > Nowy klucz tajny klienta**.
2. Wybierz okres ważności zgodny z polityką kancelarii (np. 12 miesięcy) i
   wpisz w kalendarz datę rotacji.
3. Skopiuj **Wartość** klucza od razu: później nie będzie widoczna.

## Krok 4. Konfiguracja Mike

W `backend/.env` ustaw i zrestartuj backend:

```bash
MICROSOFT_TENANT_ID=11111111-2222-3333-4444-555555555555
MICROSOFT_OAUTH_CLIENT_ID=<identyfikator aplikacji (klienta)>
MICROSOFT_OAUTH_CLIENT_SECRET=<wartość klucza tajnego>
```

`MICROSOFT_TENANT_ID` musi być identyfikatorem GUID dzierżawy. Nazwa domeny
albo `common`/`organizations` są odrzucane, a przy logowaniu Mike sprawdza,
czy konto należy do tej dzierżawy. Konto prywatne Microsoft ani konto innej
kancelarii nie połączy się.

Migracja `20261206_03_microsoft_connectors.sql` wykonuje się przy aktualizacji
(`db-init` w Compose albo `backend/scripts/migrate.sh`).

## Krok 5. Sprawdzenie

1. W Mike: **Ustawienia > Konektory > Odkryj > SharePoint > Dodaj**.
2. Zaloguj się kontem służbowym. Karta przejdzie do sekcji **Zainstalowane** i
   pokaże konto, którym się połączono.
3. W czacie zapytaj np. „Znajdź w SharePoint umowę najmu dla klienta X i
   streść ją”. Asystent pokaże wywołania „SharePoint: Search files” i
   „SharePoint: Read file”.

## RODO i tajemnica zawodowa

- Tokeny są szyfrowane i przypisane do osoby i przestrzeni roboczej. Usunięcie
  konektora kasuje je od razu. Odejście z organizacji w Mike albo usunięcie
  konta kasuje je automatycznie.
- W przestrzeni z polityką **tylko modele lokalne** konektor nie jest
  oferowany, a wywołanie podane przez model „z pamięci” jest blokowane.
- W przestrzeni z **pseudonimizacją** treść plików jest pseudonimizowana przed
  wysłaniem do modelu chmurowego. Zapytania do SharePoint idą z prawdziwymi
  danymi, ale trafiają do dzierżawy kancelarii.
- Poza tymi trybami treść pliku trafia do modelu czatu tak samo jak
  przesłany dokument. Dobierz model i politykę danych przestrzeni do
  wrażliwości spraw.
- Do rejestru czynności przetwarzania dopisz Mike jako narzędzie przetwarzające
  dane z Microsoft 365 (cel: obsługa spraw, kategorie danych jak w aktach
  spraw).

## Wycofanie dostępu

- Pojedyncza osoba: **Usuń** na karcie SharePoint w Mike oraz usunięcie
  aplikacji na <https://myapps.microsoft.com>.
- Cała kancelaria: w Entra **Aplikacje dla przedsiębiorstw > Mike > Właściwości
  > Włączone dla użytkowników: Nie** albo usunięcie rejestracji. Przy
  następnym odświeżeniu tokenu Mike usunie połączenia i pokaże konektor jako
  niepołączony.
