# Standalone Geocoding v3 runner

This client uses Google Geocoding v3 REST through `httpx.AsyncClient`.
It reuses the backend `Settings` / `GOOGLE_MAPS_API` credential and the existing
HTTP dependency. It does not use Places request types, Places exceptions, Google
SDKs, R2 workflow state, application routes, or application startup wiring.

The runner owns and closes its client. No Supabase, LLM, browser or workflow calls
are made. Live mode loads the existing backend Settings, so the existing required
backend environment settings must be valid even though the runner only uses the
Google key. Offline mode does not load Settings or credentials.

## Run from the repository root in PowerShell

Live: one default Frankfurt address, one request, no retries or redirects:

```powershell
Set-Location C:\Users\Hp\Documents\HomeScout_AI\backend
.\.venv\Scripts\python.exe -m src.services.apartment_search_sites.feature_sample_runs.geocoding_sample_run --country DE
```

Specify an address and optionally save the displayed result:

```powershell
.\.venv\Scripts\python.exe -m src.services.apartment_search_sites.feature_sample_runs.geocoding_sample_run --address "Romerberg 26, 60311 Frankfurt am Main, Germany" --country DE --output ..\.tmp\geocoding\my-result.json
```

`--address` can be repeated up to three times. More addresses are rejected before
any request. The runner disables retries even though the reusable client supports
up to three attempts with 2-second and 3-second backoffs for transient failures.
Each runner invocation sends at most three Google requests. Running it again
starts a new invocation and can incur new API usage.

Offline demonstration (zero network calls; deliberately synthetic data):

```powershell
.\.venv\Scripts\python.exe -m src.services.apartment_search_sites.feature_sample_runs.geocoding_sample_run --offline
```

The runner prints the input address, API status, every candidate's coordinates,
formatted address, Place ID, precision and partial-match indicator, followed by
full JSON. Offline output always uses a fixed synthetic two-candidate fixture,
regardless of the requested address. It is not evidence that an address resolves.
No candidate is silently selected or automatically accepted for a workflow.
`partial_match` not supplied is shown explicitly; this does not prove an exact match.

Exit codes: `0` completed (including zero matches), `1` one or more lookup failures,
`2` configuration/argument/report-output failure. `--help` describes all options.

## Google Cloud prerequisites

Enable Geocoding API in the credential's project, ensure billing is active and
allow the service under the key's API restrictions. Application restrictions must
also permit this runner's environment. Existing Places access alone does not
authorize Geocoding. Keep the key server-side. v3 sends the key in query parameters;
the runner suppresses HTTP transport logs, and errors exclude provider response
text and request URLs. Do not enable HTTP debugging when using this client.

## Offline verification

```powershell
.\.venv\Scripts\python.exe -m pytest tests/services/apartment_search_sites/test_geocoding.py -q
```

All HTTP in these tests uses `httpx.MockTransport`. Coverage includes request
encoding, candidate preservation, partial/approximate and empty matches, malformed
responses, invalid coordinates, HTTP/API errors, retry bounds, sanitization,
transport cleanup, factory setup and runner output/request limits.

## Initial live verification

Exactly three live requests were attempted during implementation, without retries
or redirects, for Frankfurt city hall, the Reichstag in Berlin, and Munich city
hall. All three returned a Geocoding access error; successful coordinate lookup
remains unverified until Google Cloud service/key access is configured.

The credential-free initial report is at `.tmp/geocoding/live-result.json` relative
to the repository root. No further live requests were made after that three-call
budget was consumed. Remaining verification used mocked HTTP only.
