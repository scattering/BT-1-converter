# BT-1 reduction / Pyodide handoff

Updated 2026-12-10 for legacy background/rescaling defaults, Craig's partial-scan
report and raw-count combination.
Earlier deployment evidence is retained below as historical evidence, not the
current combination or partial-file policy.

## Legacy background and rescaling defaults

Legacy mode now enables both detector-background matching and final count
rescaling by default, matching bare original GFORMAT. CLI switches
`--no-legacy-background` and `--no-legacy-rescale` disable each independently
(GFORMAT `-o` and `-r`); both off restores the prior `-or` profile. Existing
positive switches remain supported. `reduce_legacy` has the same defaults.
The numerical kernel was not changed. Correct remains the default conversion
mode, with unchanged behavior and independently selectable uncertainty.

The browser has two legacy-only checkboxes with help, persisted preferences and
documentation. New conversions default to both on. Result cards show applied
settings; older cached legacy results remain labelled off/off. The worker checks
the requested flags against reduction metadata before offering downloads.
The M4 cutoff still defaults to 1 degree; comparisons must explicitly match the
PROPREP cutoff (its interactive prompt defaults to 3 degrees).

This fixes a confirmed settings mismatch affecting background and scaling; it
does not establish Craig's exact original command or output, which he has not
provided. With matching settings, the actual 121/201-point email attachment
and the complete same-name scan both match original Fortran exactly: cutoffs
1 and 1.9 degrees times all four flag profiles give **16/16 declared GSAS
comparisons** and **16/16 preparation comparisons**. Four correct-mode outputs
remain byte-identical to the preceding diagnostic baseline.

Evidence is in ignored `artifacts/legacy-defaults-20261210/`: `REPORT.txt`,
`oracle/report.json`, `worker/report.json`, and `checks/`. Full native tests pass
**162 with no skips**; browser Python helpers **39**, Node helpers **29**.
The production worker in isolated Node/Pyodide passes **20 Craig cases**, with
**80 RAW/CSV/GSAS/DAT downloads byte-identical** to native. The shared matrix
passes all 22 conversions and 11 safety checks; 21 cases match exactly. The
previously documented optional correct/legacy-linear sigma has a one-ULP
difference, with identical GSAS. Portable Pyodide tests pass 115 with two
external-fixture skips; Node-only publication/I/O adaptations are documented
in the artifact report and do not alter production code.

Live local in-app-browser checks cover Craig's partial file at cutoff 1.9 with
all four checkbox combinations (3208 valid points each), new/historical result
labels, independent opt-outs, mode switching, preference persistence after
reload, a background-matching tooltip, and the Documentation tab. Numeric
download byte comparisons come from the separate worker API checks above.

## December 10 fixes

Craig's email attachment `ALFBA002.bt1` is a valid 121/201-point prefix, not the
complete 201-point NCNR file with the same name. Its SHA-256 is
`d61dca50e01213a954c9dc55193156ed5dcb3d8e9aea36f98595450d65df6ddf`.
Original PROPREP truncates to the recorded prefix; the previous CLI rejected it
by default and legacy mode rejected it even with `--allow-partial`.
Both modes now convert valid prefixes by default, retain incompleteness metadata
and warnings, and offer explicit `--require-complete` refusal. The browser uses
the same default, including the latest-file action. Interior missing rows are
still rejected. Original data and the parser's strict default are preserved.

The earlier Combine action implemented GFORMAT `-s` weighted averaging; the
requested PROPREP `-s` addition is a different operation. Combine now defaults
to `--combine-method sum`, pools aligned integer counts on each detector's common
range, and reduces once. `--combine-method weighted` explicitly retains the old
workflow. Sum requires verified instrument/calibration compatibility and masks
any pooled point with a missing source count. JSON preserves original input
provenance plus common-range/source-slice metadata; a combined RAW is exported.
Its monitor is the sum of exposures (original PROPREP retained the first monitor).
See PYTHON_MODES.md for the pooled variance and covariance assumptions.

The original 100-complete-file audit is in `artifacts/recent100-20261210/`:
400 legacy GSAS comparisons and 400 prepared RAW comparisons passed, with no
legacy numerical regression. Craig's email/attachment reproduction is in
`artifacts/craig-20261210/`; those raw inputs and generated artifacts stay ignored.

After the fixes, `make test-full` passed **158 tests, no skips**; browser Python
helpers passed **36**, JavaScript helpers **25**, and the static build includes
32 files. Independent sum/partial oracle tests cover 11 numerical cases, plus
strict refusal. The 100-file rerun passed all 800 conversions: **2,400 RAW/CSV/GSAS
files stayed byte-identical**, and JSON differed only in timestamps/output paths.
Evidence: `artifacts/fixes-20261210/`, especially
`recent100/previous-single-file-comparison.json`.

Live in-app-browser checks passed Craig's partial file in both modes, strict
refusal, the two-selection quick-action guard, legacy sum, correct mixed-cutoff
sum with covariance, explicit weighted mode, and retained result meanings after
reload. Summed RAW appears with the main downloads; individual RAW remains
collapsed. Browser download capture timed out, so this UI check does not claim
disk-saved byte parity. See `browser-ui-review.json` for that distinction.

The byte-identical production worker also passed nine targeted API/export cases
in isolated Node/Pyodide, with native output comparisons. The shared runtime
matrix passed all 19 conversions and 11 safety checks; 18 cases matched native
exactly and the previously documented optional correct/legacy-linear case
retained its one-ULP sigma difference (GSAS still exact). Node-only asset-loading
and private-MEMFS publication adapters are explicitly recorded in
`artifacts/pyodide-fixes-20261210-worker/`; this is separate from live-browser UI
evidence and does not weaken the production browser guard.

## Starting point

Work in `/Users/williamratcliff/bt1-converter`, the existing local Codex project,
not a new rewrite. It contains the validated v0.3.0 pure-Python port of
PROPREP/GFORMAT. Read `AGENTS.md`, `README.md`, `PYTHON_MODES.md`, and
`LOCAL_SETUP.md` before changing it. `SOURCE_PROVENANCE.json` records imported
source hashes. Native scientific baseline commit: `5f0e366` (relocation to user
home). Browser implementation commit `5cb0922` was published through source
commit `2e7de03`. The reduction kernels remain unchanged from that baseline;
the CLI has per-input cutoff selection, partial-file policy and raw-count pooling.
The former `/Users/williamratcliff/Documents/Codex/bt1-converter` location is
obsolete. The local environment was recreated after the move.

Reference release:
`/Users/williamratcliff/Documents/Codex/2026-11-03/task-4/bt1-modern-v0.3.0`.
Review archive:
`/Users/williamratcliff/Downloads/bt1-proprep-gformat-python-v0.3.0-review.zip`.
Do not modify those source archives or original acquisition files.

## November 13 per-scan cutoff revision

Craig requested the `-c1.9` direct-beam cutoff for the first three detectors.
The browser now exposes each BT-1 scan's M4 cutoff and a batch action for selected
BT-1 scans. Default remains 1°. RAW is already prepared and cannot receive a
new acquisition cutoff. Settings are cached per scan, survive NCNR refresh, and
are snapshotted into results; original bytes and prior results are preserved.
Invalid row drafts block conversion rather than falling back silently.

The CLI supports repeated `--input-cutoff PATH=DEGREES`, retaining `--cutoff`
as the global fallback. It validates selected resolved paths and finite
nonnegative values, and rejects duplicate or RAW targets. Worker requests pass
every BT-1 cutoff and verify `header.preparation.cutoff_m4_degrees` against the
request before offering downloads. No preparation, reduction or GSAS arithmetic
changed. Correct mode accepts differing prepared starts. Legacy still rejects
incompatible grids; different numeric cutoffs that round to the same grid may
be compatible, so do not reject on numeric inequality alone.

Current checks: `make test-full` passed **137 tests with no skips**; browser
adapter/download/FullProf helpers passed **32 native tests**; Node grouping and
cutoff helpers passed **17 tests with no skips** on this Mac. Evidence logs:
`artifacts/cutoff-test-full.log` and `artifacts/cutoff-browser-helpers.log`.
Independent oracle audit: `artifacts/cutoff-oracle-review-20261113/summary.json`
passed 10 PROPREP RAW comparisons, 48 declared GFORMAT GSAS-array comparisons,
16 detector-scope checks and eight mixed-cutoff checks. For these real scans,
1.9° removes 12/201 leading rows from each of detectors 1–3 and leaves 4–32
unchanged. These are finite tested cases, not universal numerical equivalence.

Browser comparison baselines for correct single/same-cut/mixed-cut and legacy
same-cut conversions are in `artifacts/cutoff-native-baseline-hbm3o7ep/`.
Local Chrome verified migration of old scans to 1°, selected-only batch apply
with a RAW scan included, unchanged unselected values, invalid batch rejection,
invalid row conversion refusal, per-row editing, mixed-cutoff suggestion
warnings, reload persistence and NCNR refresh persistence. A newly discovered
Mn5Si008 acquisition defaulted to 1°. Correct 1.9°/2.0°, correct 1.9°/1.9° and
legacy 1.9°/1.9° combinations all produced 3288-point results with the requested
per-input settings. Incompatible legacy mixed grids failed without adding a
result. Editing cutoffs preserved prior result snapshots.

Downloaded correct mixed-cutoff, correct same-cutoff and legacy same-cutoff
CSVs are byte-identical to their native baselines. Their JSON preparation
metadata, ordered source hashes, removed-point counts and output hashes passed
all 12 checks per case: `artifacts/cutoff-browser-downloads-wrdhidx7/` contains
`cutoff_mixed-comparison.json`, `cutoff_same-comparison.json` and
`cutoff_legacy-comparison.json`.

Cutoff implementation `4f2e374` was pushed over the existing SSH remote and
published by successful [Pages run 43460284095](https://github.com/scattering/BT-1-converter/actions/runs/43460284095).
The public build manifest matches the local build exactly; all 27 served
application/Python/runtime assets match their recorded hashes and sizes, and
all 17 source-derived assets match committed source. The two build-control
dotfiles are not public application dependencies.

Live GitHub Pages Chrome verification restored seven old scans with default
1° cutoffs and converted Mn5Si001 separately at 1.9° in correct mode: 3288 valid
points, one uniform bank and five output files, with the requested cutoff shown
on the result. Screenshot: `artifacts/cutoff-release-browser.jpg`. This single
case has UI evidence only: the Mac relocked during the extra CSV save attempt,
so no single-result saved-file parity claim is made. The three combined saved
results above provide the completed browser/native download comparisons.

## November 13 combination/download revision

The browser now guards the one-scan quick-latest action when two or more inputs
are selected, so it cannot replace that selection. **Combine N selected scans**
becomes primary for multiple selections, with separate conversion still
available. Before adding DAT or exposing new downloads, the browser validates
result names/group counts, ordered source paths/SHA-256 hashes/byte counts and
generated output SHA-256 hashes/byte counts. Result cards put
combined pattern/metadata downloads first and individual prepared RAW files in
a collapsed **Prepared input files (not combined)** section. They explain the
first-input monitor normalization and inverse-variance estimate so that a
similar intensity scale is not mistaken for an uncombined raw-count result.

The real `Mn5Si001.bt1`/`Mn5Si002.bt1` audit passed in both modes and both input
orders, with both inputs recorded and combined intensities/uncertainties
different from the first scan alone. Original sources were preserved. Evidence:
`artifacts/zach-combine-audit-fxnbl99i/report.json`. This does **not** identify
the exact cause of the reported user result; do not claim that it does.

The new browser FullProf `.dat` writer uses six header records, `XYDATA`,
`INSTRM=10`, and `INTER 1 1 0 0` (unit multipliers, no interpolation). It preserves
the original valid CSV X/Y/sigma tokens, omits invalid rows without changing
surviving angles, and reports omitted/nonpositive counts and provenance. Do
not encode missing bins with `(0, 0)` rows: actual FullProf 8.50 reader checks
gave those rows variance one. The same reader clamps valid `I <= 0` to zero
and variance one even with supplied positive sigma. The exporter preserves
these valid triples and warns rather than changing scientific data. Exact file
triples therefore do not establish identical FullProf fitting weights.

Reader evidence: `artifacts/fullprof-reader-matrix-y8udnmzz/summary.json` and
per-case comparison files. It is a parser/weighting check, not a BT-1 refinement.
The final writer outputs were also read by FullProf 8.50:
`artifacts/fullprof-export-validation-wkuxgyzm/summary.json`. Both real combined
001/002 modes imported 3300/3300 rows with normal termination and matching angles
at printed precision; intensity/variance comparisons stayed within printed
precision/internal-float bounds. DAT tokens exactly matched valid CSV tokens,
and CSV hashes were unchanged. The synthetic 98-row export retained three
interior gaps; its two nonpositive-intensity reader changes are explicitly
documented/warned, not treated as exact downstream equivalence.
FullProf remains an independent native validation executable, never a runtime
backend. The Python reduction core and existing GSAS/CSV outputs remain
unchanged. Only newly converted results gain DAT; old cached results must be
converted again to obtain it.

Current local validation: `make test-full` passed 126 tests with no skips;
`browser.test_downloads` plus `browser.test_fullprof` passed 20 native Python
tests; Node grouping tests passed 10 with no skips on this Mac; eight native
CLI/finalizer end-to-end runs passed in
`artifacts/browser-finalize-e2e-arhyv3bj/report.json`. Local Chrome passed the
two-selection quick-action guard and completed correct
combined (six outputs), single (five outputs), and separate legacy two-input
(ten outputs) conversions. Both source names,
GSAS/DAT-first links, collapsed individual RAW downloads and cache restoration
were verified.

SSH publication succeeded for `60949ad`; the earlier Mac/agent lock is resolved.
[Pages run 43451754981](https://github.com/scattering/BT-1-converter/actions/runs/43451754981)
completed successfully. The public manifest, app, worker and both new Python
modules match the tested local hashes. Live Chrome verified the selection guard
and combined 001/002 into `release_60949ad_001_002`, with 3300 valid observations
and six outputs. DAT, CSV and JSON were saved through Chrome's normal download
dialogs to `~/Downloads/`. Their downloaded bytes match the metadata hashes;
the DAT triples exactly equal valid CSV rows, and both inputs appear in order.
Screenshot: `artifacts/release-60949ad-browser.jpg`.
The actual downloaded DAT also passed FullProf 8.50: 3300/3300 observations,
normal termination and no mismatches at the reader's reported precision.
All 13 download/provenance/reader checks passed; the downloaded CSV is also
byte-identical to native correct-mode 001→002 output. Evidence:
`artifacts/fullprof-live-60949ad-nnlvz_rv/summary.json`. Downloaded originals
remain unchanged; all reader-generated files are in that ignored directory.

## What is verified

- Runtime is Python >=3.10 and NumPy >=1.24 only. Fortran is an independent
  regression oracle, not a runtime backend or fallback.
- `correct` is the default: float64, enclosing measured interval, independently
  propagated variances using squared interpolation weights, fractional GSAS
  values, and optional conditional covariance factor export.
- `legacy` preserves historical float32 operation boundaries, snapping/masks,
  linear sigma interpolation by default, and integer GSAS serialization.
  Uncertainty policy is separately selectable. Do not reorder legacy arithmetic.
- Both modes default to a uniform GSAS CONST ESD bank with explicit zero-weight
  gaps and blank padding. Preserve metadata and source/output protections.
- Latest native baseline: **126 tests passed, no skips**, including external
  fixture/Fortran checks. Log: `/tmp/bt1-pyodide-native-baseline.log` (temporary).
  Existing durable evidence also lives in `artifacts/local-project-test-full.log`
  and the validation documentation. Native success is not a Pyodide result.

Repeat the native baseline:

```sh
cd /Users/williamratcliff/bt1-converter
make test-full PYTHON=.venv/bin/python
```

The external fixture and oracle paths are documented in `LOCAL_SETUP.md` and
configured in `Makefile`. The local `.venv` uses system-site-packages, so it is
not a frozen dependency lock.

## Installed Pyodide and actual browser outcome

The earlier execution-network download blocker is **superseded**. The official
GitHub download worked in this session, without bypassing a policy denial.
Pyodide **314.0.7**, Python **3.14.2**, and NumPy **2.4.6** are installed at
`artifacts/pyodide-runtime/314.0.7/pyodide/`. The installer pins/verifies the
official core archive digest and NumPy's matching lockfile hash. Source URLs,
versions and hashes are in `artifacts/pyodide-runtime/314.0.7/provenance.json`.

Actual Chrome WebAssembly conversion testing has now run:

- All **15 conversion cases completed**; **14 passed exact native comparison**.
  Both default modes, representative real scans, combining scans and checked
  covariance arrays matched. At that revision all scientific modules were
  byte-identical to the imported release
  (`artifacts/pyodide-validation/source-integrity.json`); the later CLI cutoff
  extension is described above and leaves preparation/reduction kernels intact.
- One optional case, correct mode with `--uncertainty legacy-linear`, has one
  pre-serialization sigma differing by **one ULP**: browser
  `5.500000000092105`, native `5.500000000092106` (absolute difference
  `8.881784197001252e-16`). GSAS bytes and the other numerical columns match;
  CSV bytes and metadata output hashes differ. The strict matrix deliberately
  remains `passed: false`. Do not loosen tolerance or claim universal bitwise
  equality. The native reference used Python 3.14.5/NumPy 2.4.3.
  Diagnostics now isolate the first difference to scalar power at
  `bt1modern/reduce.py:207`: `float(np.sum(scaled_noise) ** 2)`. The summed sigma
  matches, but Pyodide's variance is one ULP lower and reciprocal weighting
  propagates the difference. Square roots agree for their respective inputs.
  The compiled-library/compiler/version cause is not independently isolated.
  See `sigma-difference-analysis.json`; algorithms, thresholds and the original
  strict report remain unchanged.
- **10 browser safety checks passed**, and source hashes were unchanged.
- Portable browser tests: **112 run, 110 passed, two skipped**, no failures or
  errors. Two native external-fixture tests skipped. Two hard-link tests and
  the compiled Fortran differential class were explicitly omitted; they remain
  native evidence. The separate adapter safety suite passed **nine native tests**.

Reports: `artifacts/pyodide-validation/browser-validation.json`,
`native-baseline.json`, `native-summary.json`, `filesystem.json`,
`adapter-tests.log`, `native-sigma-diagnostics.json`,
`chrome-sigma-diagnostics.json`, and `sigma-difference-analysis.json`.

## Browser publication compatibility

The actual Pyodide probe found **`os.link` absent**, while `os.replace` and
symlinks work. `browser/adapter.py` adapts only the CLI's `os` reference during
synchronous browser conversion. New files use a destination-existence check
followed by rename of the complete staged file; overwrite keeps `os.replace`.
This is restricted to a dedicated serialized worker with private MEMFS, with
explicit filesystem checks. It must not be generalized to shared/mounted filesystems
or asynchronous concurrent writers. The original CLI still controls input
protection, source hashes, staging and explicit overwrite. Native CLI behavior
and scientific algorithms are unchanged. Multiple-file publication remains
multiple filesystem operations.

## Direct NCNR retrieval and UI

Browser fetch/CORS and SHA-256 verification were exercised directly against
`https://ncnr.nist.gov/pub/ncnrdata/bt1/202610/Messegee/?format=jsonld`.
`Mn5Si005.bt1` and `Mn5Si006.bt1` were verified and inspected as complete
201/201-point scans, then converted separately in correct/independent mode.
Each produced 3300 valid points and one GSAS bank, with RAW/GSAS/CSV/JSON output.
Evidence: `artifacts/pyodide-validation/ncnr-complete-browser.json`.
Their temperatures differ (approximately 80 K and 250 K); they were not combined.
Newest does not imply complete. Partial scans require explicit correct-mode
permission, and combination must remain an explicit compatible choice.

The production `dist/` preview was exercised in Chrome: all seven listed NCNR
scans fetched with SHA verification; the latest complete scan `Mn5Si006.bt1`
quick-converted; Chrome's normal Save dialog wrote `Downloads/Mn5Si006.gsas`.
Native re-reading confirmed one bank and 3300 points. The explicit
`Mn5Si002.bt1` + `Mn5Si001.bt1` combination named `Mn5Si_low_temperature`
produced one bank/3300 points and five downloads. Mixed-temperature
`Mn5Si002.bt1` + `Mn5Si006.bt1` was refused without an explicit override.

IndexedDB caching with memory fallback is implemented, with preferences in
localStorage. Reload testing restored seven inputs and two results (about
1.1 MiB) and their download links. Local RAW upload/legacy conversion and
explicit partial-scan refusal/opt-in were verified. No acquisition data is
sent to a conversion server; download copies remain the durable export.

Live Chrome verification at the public Pages URL confirmed runtime loading,
direct NCNR fetch with all seven SHA-256 values verified, and quick conversion
of complete `Mn5Si006.bt1` to one bank/3300 points/four outputs. A normal browser
download of the Mn5Si006 GSAS file parsed natively as one bank/3300 points
and matched the validated local output SHA-256. Selecting the suggested
`Mn5Si002.bt1`/`Mn5Si001.bt1` group did not trigger another conversion;
explicit combination named `Mn5Si_low_temperature` produced one bank/3300
points/five outputs. Public-site reload restored seven inputs and two results
(about 1.1 MiB) from IndexedDB. The observed `Mn5Si007.bt1` snapshot was partial,
174/201 points, modified November 12 at 8:54:45 PM EST; later snapshots may grow.

The follow-up Workspace/Documentation tabs and accessible field help passed
local Chrome checks: direct `#documentation` loading, arrow/Home/End navigation,
help open/Escape close, and documentation access during runtime loading and
conversion without losing workspace state. This follow-up UI is now published
as `bb745be` through
[run 43362590637](https://github.com/scattering/BT-1-converter/actions/runs/43362590637).
Public Chrome checks verified direct documentation navigation, tab controls,
M4 help/Escape dismissal, and Mn5Si006 conversion (3300 points/four outputs).
Screenshot: `artifacts/pyodide-validation/documentation-published.jpg`.
The initial deployment record remains below.

## GitHub and publishing status

The user authorized connecting this checkout and publishing its browser app to
`https://github.com/scattering/BT-1-converter`. `origin` is the SSH URL
`git@github.com:scattering/BT-1-converter.git`. Existing 1Password SSH
authentication and `git fetch origin` succeeded; no keys/config were changed.
The repository's default branch is `main`. The authorized push succeeded using
the existing SSH/1Password setup; the earlier locked-agent blocker is resolved.

GitHub Pages uses `build_type: workflow` and is **deployed and verified live** at
[https://scattering.github.io/BT-1-converter/](https://scattering.github.io/BT-1-converter/).
[Run 43348393458](https://github.com/scattering/BT-1-converter/actions/runs/43348393458)
successfully built/deployed source `2e7de03` (implementation `5cb0922`). The
initial deployment used manual workflow dispatch. The public build manifest
matches local `dist/`, and HTML/worker/WASM requests returned HTTP 200 with
the expected MIME types. Chrome interaction checks above ran around
8:56–8:59 PM EST on November 12, 2026.

`.github/workflows/pages.yml` runs grouping tests, installs the verified runtime,
builds a static artifact, uploads and deploys it. It triggers on changes to
`browser/` source (excluding Markdown), `bt1modern/`, or the workflow on `main`,
and on manual dispatch. Documentation-only commits do not redeploy. The optional
real-fixture grouping test skips in CI because local acquisition artifacts are
not committed.
`browser/build_site.py` includes only UI assets, scientific Python modules,
browser adapter and pinned runtime, excluding fixtures/reports/acquisition
archives. Public `build-info.json` records hashes without local source paths.

## Future maintenance

The initial installation, browser validation, recorded UI checks and first public
deployment are complete. Preserve the diagnosed one-ULP result and explicit
test omissions; do not modify algorithms or thresholds merely to make exact
parity green. For future code changes, rebuild/retest the affected behavior,
observe the Pages workflow, and record the deployed commit and public checks.
Keep original acquisitions and source archives read-only and generated evidence
outside Git. The production configuration uses relative URLs and disables
local validation/evidence endpoints.

Exact installation/preparation/serving/build commands and scope details are in
`browser/README.md`. The native baseline and browser evidence are distinct.

Do not claim scientific equivalence solely from serialization parity. Existing
limits on monitor/calibration uncertainty, conditional covariance and instrument
profile validation remain in force. No scientific algorithms or original
acquisition files were changed for this browser port.
