# BT-1 conversion in a local browser

This harness runs the existing `bt1modern` Python/NumPy package in a dedicated
Pyodide Web Worker. It loads the runtime and converter from this Mac, accepts
BT-1/RAW files, and exposes conversion results as browser downloads. It is a
local validation harness with a separate static build for GitHub Pages. The scientific package is
unchanged in its preparation/reduction algorithms; the CLI accepts per-input
cutoff settings and `browser/adapter.py` handles the worker's publication boundary.

## Explore pattern

**Explore pattern** is a separate tab, available while the conversion runtime is
loading. Open a saved conversion with its **Explore pattern** button, or import
reduced CSV, XY/XYE, FullProf XYDATA (`INTER 1 1 0 0`) or GSAS CONST ESD patterns.
Raw detector-bank `.bt1` and `.raw` files need conversion in Workspace first.
Saved conversions use their CSV values and wavelength from the matching JSON
metadata; GSAS imports retain serialized values. Import coordinates are 2θ in
degrees. Unsupported GSAS variants are rejected explicitly.

Enter a Hermann–Mauguin symbol or international number 1–230, then choose the
setting and edit the cell. The initial P1/5 Å cell is only a starting point.
Symmetry constrains equivalent edges and fixed angles; monoclinic unique axes,
rhombohedral versus hexagonal axes and origin choices are explicit. Wavelength
must match the measured data when comparing in 2θ. Axis controls also show d
spacing and Q = 2π/d. Plot display choices do not modify stored intensities.

Select up to four measured patterns for comparison. Zoom/pan controls, clickable
HKLs and linear/square-root/log intensity views aid inspection. Nonpositive
values that cannot be represented by the selected transform are omitted from
the display only. Explicit zero-weight gaps break the trace; unusually large
coordinate intervals in imported data also break it as a labeled drawing
inference. No observations or uncertainties are inserted. Recorded wavelengths
stay with their measured patterns when using d/Q; patterns without wavelength
metadata use the editable calculation wavelength, with a visible note.

**Reflection CSV** downloads all calculated families, even when the table or
plot limits how many are displayed. **Plot SVG** exports the current view and
**Save workspace** records phases, peak assignments, wavelength provenance and
display settings as JSON. **Load workspace** validates and restores that state;
it also accepts earlier single-cell JSON exports. Measured arrays are not in
the JSON: reimport the corresponding pattern files when needed. Explorer state
persists in localStorage independently of conversion settings; manually imported
patterns remain in memory for this tab.

Calculated ticks show reflection positions and HKLs, including general-position
systematic absences from the full symmetry operations. Multiplicity includes
Friedel pairs; accidentally coincident inequivalent families remain separate.
The overlay does **not** predict intensity, identify a phase or model magnetic
order. Atomic positions can cause additional cancellations: for
example, Fd-3m allows 222 generally, even though an ideal diamond structure can
cancel it. This is a manual indexing aid, not an atomic-structure calculation.

### Phases and CIF import

Keep several candidate phases in the explorer and choose an active phase for
editing. Each phase has its own name, color, visibility, space-group setting and
unit cell. Visible phases have separate labeled reflection rows on the plot;
the reflection table follows the active phase. Up to eight phases are supported.

Import a local CIF to add cells and symmetry from its data blocks. Atomic
coordinates are not used to predict intensities. CIF wavelengths do not replace
the measurement wavelength. Numeric standard uncertainties in cell values are
recognized, but do not become fit weights. Recognized symmetry-operation loops
identify the matching bundled setting; conflicting or unsupported metadata and
cells inconsistent with their stated symmetry are rejected. Per-block errors
let valid phases from the same file remain usable. Review any setting-choice
warnings, especially files specifying only an international number.

### Temperature series and pattern differences

The explorer's **Temperature series** tools use the measured mean temperature
from each individual conversion's matching JSON sidecar. The scan's recorded
temperature range remains visible. Nominal setpoints and numbers in filenames
are not treated as measurements. Combined scans retain their source temperature
range but have no automatically assigned representative temperature. Enter a
manual temperature in kelvin for an imported or combined pattern, or to override
the displayed measurement; clearing it restores the metadata value. Manual
values are labeled and saved by stable pattern identity in the workspace.

Select scans independently of the four-pattern main overlay. The waterfall sorts
by temperature and keeps repeated temperatures as separate traces; missing
temperatures are explicitly excluded until supplied. Vertical offsets and
optional display normalization affect the drawing only. Gaps break each trace.
Comparisons in 2θ require compatible wavelengths and acquisition conditions;
temperature alone does not establish sample, field or intensity-scale equivalence.

Choose a 2θ region to plot the recorded-bin maximum position, maximum intensity
or trapezoidal integrated intensity versus temperature. Integration includes
only complete adjacent valid intervals inside the region, and reports actual
coverage. No missing interval is bridged, no boundary value is interpolated and
no background is removed. A sampled maximum is not a fitted peak center; a
regional integral can include background or several overlapping peaks. CSV
exports retain temperatures, their provenance, coverage and the numerical
statistics. Integral sigmas are conditional on independent bins and aggregate
shared trapezoid-endpoint weights before quadrature. Conversion covariance is
not consumed; known reference-interpolation correlations suppress integral
sigmas rather than presenting them as independent observations.

In **Pattern differences**, choose A and reference B and an explicit fixed scale
to calculate `A − scale × B`. The default matches recorded 2θ values within
1e-7 degrees on A's full grid. Unmatched or masked positions remain invalid.
Optional linear interpolation of B onto A uses only adjacent valid reference
points, never extrapolates, and never crosses a declared or inferred gap.
Known wavelength mismatches are rejected. Missing wavelengths require explicit
confirmation that the measurement wavelengths agree. The plot uses a signed
linear intensity axis so negative differences remain visible.

For independent input patterns, marginal uncertainties use
`sigma_difference = hypot(sigma_A, scale × sigma_B)`. Interpolated reference
variance uses squared interpolation weights. These uncertainties condition on
the chosen scale and exclude monitor, calibration and scale uncertainty and
inter-bin covariance. Known shared input sources suppress unavailable
cross-pattern uncertainties; a pattern subtracted from itself uses the exact
same-pattern covariance. Source hashes identify snapshots, not proof of
statistical independence. Inputs without uncertainties do not acquire invented
sigmas. Review the exported warnings, including inherited legacy uncertainty
policies, before using a difference quantitatively.

Download the difference and its provenance or add it to the main explorer.
The analysis CSV includes a `break_before` column; JSON retains the full derived
pattern and warnings. CSVs with unavailable sigmas (blank fields) or exact zero
sigmas cannot be reimported as measured patterns by the existing strict reader.
Use the in-session add button for derived overlays and retain JSON provenance.
Source patterns are preserved. Derived arrays remain in this tab; workspace JSON
saves analysis selections, manual temperatures and controls, not measured or
derived arrays. Reimport the same files to reconnect their saved temperatures;
recalculate differences from their sources after reopening the app.

### Pick peaks, assign HKLs and fit a cell

Choose a measured pattern as the pick source, then pick near a peak or enter its
observed 2θ. The picker snaps to a recorded local maximum within the search
window; it does not fit a peak profile or infer a sub-bin center. Gaps and invalid
observations are excluded. Assign the peak to the active phase and enter its
HKL, or choose an allowed calculated reflection. Review assignments individually:
overlapping peaks, magnetic scattering and an incorrect phase can make a
plausible assignment wrong.

Preview a lattice fit using selected assignments for the active phase. The
wavelength is fixed; the fit solves a symmetry-constrained reciprocal metric by
least squares in **1/d²**, then reports the candidate cell, initial/final angular
RMS and per-peak residuals. Supply enough independent reflections to constrain
every free metric parameter. A rank-deficient fit, impossible cell or forbidden
assignment fails explicitly. A just-determined fit has no redundant observations
to check the assignments.

Without angular uncertainties, observations have equal weight in 1/d². Optional
σ(2θ) values are propagated to that coordinate; intensity uncertainties are not
peak-position uncertainties. No cell error bars, instrumental zero shift,
displacement or profile parameters are inferred. Interpolated or overlapping
peaks can be correlated, which this fit does not model. Applying a successful
preview updates that phase's cell only; source patterns and conversion results
remain unchanged. Edits invalidate the preview so an obsolete fit cannot be
applied.

The viewer runs independently of the Python reduction worker. Symmetry data are
bundled locally from spglib 2.7.0 (BSD-3-Clause, distributed with attribution),
covering all 230 types and 530 Hall settings. `tools/generate_space_groups.py`
reproduces them and verifies operations and absences against Gemmi 0.7.4; these
are development dependencies only. Reflection enumeration uses a reciprocal
metric and conservative complete bounds, and rejects excessive work rather
than silently truncating a pattern. Neither converter mode gains a new runtime
backend or dependency.

Initial viewer validation on December 10, 2026: the JavaScript implementation matched
Gemmi on 385,840 absence decisions and 51,334 complete reflection-family
comparisons across all 530 settings, including positions and multiplicities.
The report is `artifacts/explorer-science.json`. Native conversion regression
tests also passed (162 tests, no skips), along with 39 browser Python tests.
All 59 JavaScript tests passed. Live browser checks covered Craig's saved
pattern, lattice edits, absences, invalid-input recovery, file imports and
downloaded CSV/SVG/JSON exports. A new browser conversion also completed and
appeared in the explorer. UI evidence is `artifacts/explorer-ui-20261210.json`.

The indexing/CIF extension passed 102 JavaScript tests, 162 native conversion
tests (no skips), and 39 browser Python tests. Independent NumPy SVD/least-squares
fits using Gemmi-derived invariant metrics matched all 530 settings and 15,556
positions (maximum cell discrepancy 2.42e-13). Gemmi-generated CIFs covering all
530 settings and 7,388 operations imported with exact cell preservation.
Reproduce these checks with `tools/validate_indexing.py` and
`tools/validate_cif.py`; reports are `artifacts/indexing-oracle.json` and
`artifacts/explorer-cif-validation.json`.

The live browser imported two CIF phases and a synthetic FCC pattern, picked
recorded maxima directly and through the angle control, assigned HKLs, previewed
and applied a cell fit, rejected forbidden/mixed-wavelength assignments, and
restored saved picks after same-file reimport. Five 0.02°-sampled peaks recovered
a=3.615128141935339 Å from a pattern generated at 3.615 Å; angular RMS was
0.00526278°. The applied/exported cell exactly matched the preview, while the
other phase was unchanged. Downloaded assignment residuals, all-phase reflection
CSV, workspace JSON and visible-phase SVG were inspected. Evidence is under
`artifacts/indexing-ui-20261210/`.

Temperature-series/difference validation on December 10, 2026: 128 JavaScript,
162 native conversion (no skips), and 39 browser Python tests passed. An
independent NumPy interpolation-matrix/covariance calculation checked 100
synthetic cases: 5,189 difference values, 7,596 validity decisions and 100 region
integrals. Maximum absolute difference errors were 1.14e-13 in intensity and
1.07e-14 in sigma. Reproduce with `tools/validate_pattern_analysis.py --output
artifacts/pattern-analysis-oracle.json`.

Live browser checks covered repeated temperatures, sampled peak shifts,
signed/gapped differences, missing-wavelength acknowledgment, shared-source
uncertainty suppression, stale-preview invalidation, downloaded CSV/JSON/SVG,
and restored manual temperatures after same-file reimport. A 100-pattern,
330,000-point synthetic series produced all 100 trend/table entries, correctly
reported ten partially covered regions, and retained 3,287 valid bins in a
selected difference. Real metadata was checked against 200 saved per-output
sidecars. Evidence is under `artifacts/series-ui-20261210/`; these are validation
fixtures, not measurements of temperature-dependent material properties.

## Installed runtime and provenance

The pinned installation is **Pyodide 314.0.7**, **Python 3.14.2**, and
**NumPy 2.4.6**, using the Pyodide `pyemscripten_2026_0_wasm32` package ABI.

- Runtime directory: `artifacts/pyodide-runtime/314.0.7/pyodide/`.
- Download URLs, package versions, sizes and SHA-256 evidence:
  `artifacts/pyodide-runtime/314.0.7/provenance.json`.
- Core archive SHA-256 is pinned in `install_runtime.py` from the official
  GitHub release asset digest. NumPy is verified against the matching runtime's
  `pyodide-lock.json`; that lockfile's SHA-256 is recorded too.
- Sources: [official release](https://github.com/pyodide/pyodide/releases/tag/314.0.7)
  and [official installation documentation](https://pyodide.org/en/stable/usage/downloading-and-deploying.html).

Installation uses the official GitHub core archive and the official documented
CDN for its matching NumPy wheel. Installed runtime files, fixture copies and
test evidence stay in ignored `artifacts/`. There is no global Python/npm
installation, and conversion does not invoke Fortran or native subprocesses.

## Run on this Mac

From the project directory:

```sh
cd /Users/williamratcliff/bt1-converter
.venv/bin/python browser/install_runtime.py
```

Create the native comparison baseline **once**, if
`artifacts/pyodide-validation/native-baseline.json` does not already exist:

```sh
.venv/bin/python browser/prepare_validation.py
```

Preparation copies representative real inputs from the read-only fixture path
in `LOCAL_SETUP.md`, creates synthetic edge cases, and runs the same validation
cases in native Python. Existing baselines/results are deliberately refused.
`--real-fixture-dir /absolute/path` selects another input archive;
`--synthetic-only` omits the two real scans and reduces the scope of evidence.
`--out /absolute/fresh/path` creates a separate native reference, but the current
browser harness reads the default `artifacts/pyodide-validation/` location.
Archive an older validation directory before generating a replacement there.
Do not overwrite earlier evidence or modify the original acquisition files.

Start the loopback server and leave it running while using the browser:

```sh
.venv/bin/python browser/serve.py --port 8766
```

Open [the local harness](http://127.0.0.1:8766/browser/). The page first loads
Pyodide/NumPy and probes actual browser filesystem support. Then:

1. Click **Run browser validation** to compare native and browser conversions.
2. Select a `.bt1` or `.raw` file, or click **Convert bundled test fixture**.
3. Choose the mode and uncertainty policy, then convert and download outputs.
4. Download results for durable storage. The worker filesystem is temporary;
   the browser workspace adds an IndexedDB cache for inputs/results when storage
   is available. Multiple inputs are separate conversions unless **Combine
   scans** is explicitly selected.

Correct mode is the default. Conditional covariance is available only with
correct mode and independent uncertainty. Selecting legacy mode enables
**Match detector backgrounds** and **Rescale counts** by default, matching
bare original GFORMAT. Each checkbox can be turned off independently (equivalent
to GFORMAT `-o` and `-r`, respectively), and preferences persist across reloads.
The controls apply only in legacy mode. Results show the settings used for that
conversion; older cached legacy results retain their historical off/off label.
JSON includes applied settings, detector offsets and rescale factor. The worker
verifies these settings against the request before exposing downloads.
The M4 cutoff remains 1 degree by default; select the same cutoff as PROPREP
when comparing results. **Convert available data from
unfinished scans** is enabled by default in both modes. An unfinished file must
contain a valid contiguous prefix; its partial label, recorded/planned point
counts and warnings are retained. Turn this option off to require complete
acquisitions. **Fetch & convert latest** follows the same setting: the default
converts the newest usable snapshot, including a partial one; strict mode seeks
the latest complete scan and says so.

The new **Workspace** and **Documentation** tabs keep guidance available while
the runtime loads or a conversion runs, without resetting scans, settings or
results. Keyboard users can move between tabs with arrow keys, Home and End.
Field help buttons provide explanations such as M4 and uncertainty choices;
Escape closes the open help. Local Chrome checks passed for direct
`#documentation` navigation, keyboard/help interactions and switching tabs
during a successful conversion. The help revision is now published as
`bb745be` through
[run 43362590637](https://github.com/scattering/BT-1-converter/actions/runs/43362590637).
Public Chrome checks verified direct documentation navigation, both tabs,
M4 help/Escape dismissal, and a completed Mn5Si006 conversion with 3300 points
and four outputs. The initial deployment results below remain a separate record.

The server binds only `127.0.0.1`, disables directory listings, and serves only
the harness, Python modules/tests, runtime assets and validation inputs/reports.
Browser evidence is written to the local project through a bounded JSON endpoint
that requires the loopback page's origin. No remote conversion service receives
uploaded files. Stop the server with Ctrl-C when finished.

## Per-scan M4 cutoff

Each BT-1 row has an **M4 cutoff (°)** setting, initially **1°**. Enter **1.9**
for the requested `-c1.9` direct-beam cut. To change a group, select its rows,
enter the cutoff in the batch control and apply it to the selected BT-1 scans.
Unselected scans keep their values. Prepared RAW rows are not eligible because
they have already passed through preparation.

This is the original acquisition M4 coordinate for detectors **1–3**, not a
2θ trim of the whole reduced pattern. Detectors 4–32 keep their recorded data.
Correct mode keeps recorded M4 at/above the cutoff using its existing numerical
tolerance; legacy mode uses historical float32/NINT rounding to an input row.
Neither the mode nor its uncertainty policy changes when a cutoff is edited.

Settings are cached with each scan, separately from the original bytes, and
survive reload and refresh of that NCNR scan. Blank, negative or nonfinite values
are rejected. A cutoff that removes an entire required bank is rejected during
preparation. Changing settings does not rewrite completed results: rerun the
conversion to obtain new output, and review its per-input cutoff record.

The default raw-count sum combines only the common aligned measured range of
each detector, in either mode. Different cutoffs can exclude additional leading
points from a less-trimmed input; the common ranges, source slices and exclusions
are recorded in JSON. The optional weighted method retains the previous rules:
correct mode accepts different prepared starts, while legacy weighted combination
requires identical prepared grids and calibrations.
Combination suggestions warn about different cutoff settings without altering
the chosen values or establishing scientific equivalence.

The worker passes each setting to `--input-cutoff PATH=DEGREES` and verifies the
applied cutoff in each input's preparation metadata before exposing downloads.
JSON records requested cutoff and removed leading-point counts for every input;
result cards retain the cutoff settings used for that conversion.

Historical checks for the November 13 cutoff revision passed 137 full native tests without skips,
32 browser adapter/export tests run natively, and 17 Node grouping/cutoff tests.
The independent oracle audit passed 10 PROPREP RAW and 48 GFORMAT declared-array
comparisons; the preparation/reduction kernels retain their release hashes.
Chrome checks covered batch scope (including selected RAW), invalid drafts,
per-scan edits, reload/NCNR-refresh persistence, new-scan defaults and correct/
legacy combinations. Downloaded mixed-cutoff correct, same-cutoff correct and
same-cutoff legacy CSVs matched native output byte for byte, with requested
per-input preparation metadata and unchanged source hashes. Evidence is in
`artifacts/cutoff-oracle-review-20261113/summary.json` and
`artifacts/cutoff-browser-downloads-wrdhidx7/`.

Revision `4f2e374` is published through successful
[Pages run 43460284095](https://github.com/scattering/BT-1-converter/actions/runs/43460284095).
The public manifest and all 27 served application/runtime assets match the local
build. On the live site, Chrome also converted Mn5Si001 separately at 1.9° in
correct mode: 3288 valid points, one uniform bank and five output files, with
the cutoff displayed on the result. This last check is UI-only; the saved-file
comparisons above cover the three combined cases. Screenshot:
`artifacts/cutoff-release-browser.jpg`.

## Selecting scans and identifying combined results

December 10 validation: the full native suite passed **158 tests without skips**,
browser Python helpers **36**, and JavaScript helpers **25**. Independent Fortran
checks covered 11 partial/sum/weighted numerical cases. Rerunning 800 conversions
over 100 complete scans left all 2,400 RAW/CSV/GSAS outputs byte-identical.
The live in-app browser converted Craig's 121/201-point attachment in both modes,
verified strict refusal and the two-selection guard, and produced legacy summed,
correct mixed-cutoff summed/covariance, and explicit weighted results. Reload
preserved their method/partial labels. Download capture timed out; no disk-saved
browser-byte comparison is claimed for this UI run. Evidence is under
`artifacts/fixes-20261210/`.

The actual production worker passed nine targeted API/export cases under
isolated Node/Pyodide with native comparisons, including Craig's file, strict
refusal, sum/weighted methods and mixed cutoffs. Its 19-case shared matrix
completed all conversions and 11 safety checks; 18 cases matched exactly, with
the existing optional correct/legacy-linear one-ULP sigma difference unchanged
(GSAS exact). The Node asset/publication adapters and hashes are documented in
`artifacts/pyodide-fixes-20261210-worker/`. These worker checks are distinct from
the live UI checks above.

With two or more scans selected, **Combine N selected scans** is the primary
action; **Convert N separately** remains a distinct choice. Suggested groups
only select inputs. The one-scan **Fetch & convert latest** shortcut refuses to
replace a selection of two or more scans and points back to those actions,
preserving the current selection and results.

Before creating DAT or exposing new download links, the browser verifies result
names/group counts, ordered input paths/SHA-256 hashes/byte counts, and output
SHA-256 hashes/byte counts against the conversion request and generated files.
The selected combination method is also verified against the result metadata.
Combined results show their input filenames and method above the downloads.
The default **Add raw counts (PROPREP -s)** pools integer detector counts before
reduction and records the sum of monitors as exposure; it does not normalize
the result back to the first scan's scale. A combined `.raw` download appears
with GSAS, FullProf DAT, CSV, JSON and optional covariance. Individual prepared
RAW files remain in the collapsed **Prepared input files (not combined)** section.

Raw-count addition requires the original BT-1 metadata, identical calibration
and verified instrument configuration. Only common aligned detector ranges are
used; exclusions are reported. Missing counts in any source mask the pooled
observation. The independent-count assumption requires separate acquisitions
of the same sample/state, not overlapping snapshots of a growing scan. See
[the numerical contract](../PYTHON_MODES.md#combining-acquisitions).

**Weighted average (GFORMAT -s)** preserves the earlier monitor-normalized
inverse-variance estimate, with the first input as normalization reference.
It also accepts prepared RAW and does not produce a summed RAW file. Previously
cached results are labelled with their historical weighted method; changing
today's selector does not relabel or recalculate them.

The following is historical evidence for the November 13 weighted workflow.
A real-data audit of `Mn5Si001.bt1`/`Mn5Si002.bt1`
succeeded in both modes and both input orders, with both sources in metadata
and different combined intensities/uncertainties from the first scan alone.
This establishes the checked combination behavior, not the exact sequence
behind a reported first-scan-only result. Those local checks passed: the full
native suite (126 tests, no skips), 20 browser download/FullProf helper tests
run natively, 10 Node grouping tests on this Mac (no skips), and eight native
CLI/finalizer end-to-end runs. The latter report is
`artifacts/browser-finalize-e2e-arhyv3bj/report.json`. Local Chrome verified that
the quick action preserves two selected inputs and existing results, then
completed a two-input correct conversion (six outputs),
a single-input correct conversion (five outputs), and separate legacy conversion
of two inputs (ten outputs). The combined result names
both sources and offers GSAS/DAT before the collapsed individual RAW files;
reload restored the new result and DAT link.

Revision `60949ad` is published through successful
[Pages run 43451754981](https://github.com/scattering/BT-1-converter/actions/runs/43451754981).
The public manifest and application/Python module hashes match the tested build.
Live Chrome verified the two-selection guard and a 3300-point combined result,
then saved its DAT, CSV and JSON through the normal download dialogs. Downloaded
hashes match the JSON record, both input sources are recorded in order, and DAT
triples exactly equal valid CSV rows. Earlier published checks below remain
historical evidence.

FullProf 8.50 then read that downloaded DAT with normal termination and all
3300 observations, with no mismatches at its reported precision. The downloaded
CSV is byte-identical to the native correct-mode 001→002 result. All 13 checks
passed in `artifacts/fullprof-live-60949ad-nnlvz_rv/summary.json`; the downloaded
originals were not modified.

## FullProf DAT export

The browser additionally exports a `.dat` pattern in FullProf **XYDATA** format
for **INSTRM = 10**. It has exactly six header records, beginning with `XYDATA`;
the control record `INTER 1 1 0 0` uses unit X/Y multipliers and variable-step
input with no additional FullProf interpolation. This follows the
[FullProf manual's INSTRM = 10 format](https://fullprofsuite.github.io/FullProf-Web/downloads/Docs/FullProf_Manual.pdf).

After the header, each row contains **2θ in degrees, intensity, sigma**. The
writer copies the exact numeric tokens from valid rows of the pre-serialization
CSV, including fractional values in legacy mode. Invalid bins are omitted and
the surviving angles are unchanged. Gaps therefore remain absent observations;
the exporter neither fills them nor inserts intensity/sigma placeholders that
an importer might give weight. The uniform GSAS file and CSV/JSON validity
metadata remain available alongside DAT.

Exact triples in the file do not guarantee identical downstream weighting.
Actual **FullProf 8.50** reader probes changed valid nonpositive intensities
(`I <= 0`) to zero and their variance to one, even when a different positive
sigma was supplied. It also assigned variance one to `(I, sigma) = (0, 0)`
placeholders, which is why invalid bins are omitted from DAT. The exporter
preserves valid nonpositive triples and reports a warning/count when present;
it does not silently alter them to mimic this reader behavior. Review these
points before fitting, and retain CSV/JSON as the numerical/provenance record.
DAT contains marginal sigmas, not the optional conditional covariance factor.
DAT is added to newly converted results. Previously cached results retain their
original downloads; rerun the conversion to obtain DAT. The Python reduction
core and existing GSAS/CSV outputs are unchanged by this browser export.

The actual FullProf 8.50 reader accepted the new writer's combined
`Mn5Si001.bt1`/`Mn5Si002.bt1` DAT exports in both correct and legacy modes:
3300/3300 rows, normal termination, and matching angles at printed precision.
Intensity/variance comparisons stayed within the reader's printed precision
and internal floating-point bounds. The exported tokens exactly matched valid
CSV tokens, and CSV hashes were unchanged. A synthetic 98-row export omitted
three interior invalid bins without filling them; its only observed reader
changes were the two documented nonpositive-intensity cases.

Evidence: `artifacts/fullprof-export-validation-wkuxgyzm/summary.json` and
`artifacts/fullprof-reader-matrix-y8udnmzz/summary.json`, with per-case
comparison files. These are version-specific parsing/weighting checks, not a
validated instrument profile or refinement of the BT-1 sample.

## Static build and GitHub Pages

The connected repository is
[scattering/BT-1-converter](https://github.com/scattering/BT-1-converter).
The live Pages address is
[https://scattering.github.io/BT-1-converter/](https://scattering.github.io/BT-1-converter/).
**Published and verified in Chrome on November 12, 2026, approximately
8:56–8:59 PM EST.**
[Deployment run 43348393458](https://github.com/scattering/BT-1-converter/actions/runs/43348393458)
succeeded for source commit `2e7de03`, containing implementation commit
`5cb0922`. The deployed build manifest matches the locally tested artifact.
The authorized SSH push succeeded using the existing 1Password setup.

Build and preview the public artifact locally:

```sh
.venv/bin/python browser/install_runtime.py
.venv/bin/python browser/build_site.py
.venv/bin/python -m http.server 8767 --bind 127.0.0.1 --directory dist
```

Open `http://127.0.0.1:8767/`. The builder uses explicit source lists: the UI,
converter Python modules, browser publication adapter and pinned Pyodide/NumPy
runtime. It generates relative runtime paths so project-site hosting works.
It excludes native/browser test fixtures, reports, acquisition archives and
local path provenance. `dist/build-info.json` records public asset hashes and
runtime provenance. An existing output directory is replaced only if it bears
this builder's marker; unrelated directories are refused.

`.github/workflows/pages.yml` builds and uploads `dist/` on relevant source
pushes to `main` or manual workflow dispatch, then deploys through the
`github-pages` environment. Its path filter covers `browser/` source files,
`bt1modern/`, and the workflow itself; Markdown-only documentation changes do
not trigger deployment. Node's built-in test runner checks grouping behavior
before the build. The optional real-fixture grouping test skips in CI because
the local acquisition artifacts are deliberately excluded from Git.
The public configuration disables local test/evidence endpoints. Conversion
runs in each visitor's browser; NCNR retrieval requests go directly to NCNR.
No server receives uploaded acquisition data.

The new workspace UI includes IndexedDB storage for scan bytes and generated
results, with small preferences stored separately in localStorage. A storage
failure falls back to the current tab's memory and reports the limitation.
Saved work can be removed through **Clear saved workspace**. Browser storage
is scoped to the origin, so localhost and GitHub Pages have separate caches;
browser eviction/private browsing can also limit persistence. Download files
for long-term storage. Chrome reload testing of the production build restored
seven inputs and two results (about 1.1 MiB) with working download links.
Local RAW upload/legacy conversion and explicit partial-scan refusal/opt-in
were verified in Chrome. Live-site testing also verified suggestion selection,
conversion/download, and restoration of seven inputs and two results after
reload on the public origin.

## Browser filesystem adapter

The page records `os.link`, `os.replace`, and symlink behavior in the actual
browser runtime before testing conversions. Native CLI publication uses hard
links for exclusive creation; the browser adapter changes only `cli.os` during
the synchronous conversion call, leaving the real `os` module and scientific
code untouched. Native Python keeps the original publication path.

The adapter is valid only in a **dedicated, serialized worker with private
MEMFS**. It checks the worker and source/destination filesystem types. For new
outputs it refuses any existing destination, including a dangling symlink,
then renames the completed staged file synchronously. The worker queue never
yields between that check and rename, and MEMFS has no external writer. This
is not a general hard-link replacement and must not be used with shared,
mounted, or concurrently written filesystems. Overwrite uses `os.replace` after
the same MEMFS checks. The original CLI retains source alias protection,
source hashes, staging, and explicit overwrite rules. Publishing multiple
output files remains multiple operations, not one filesystem transaction.

## What the validation measures

`validation.py` runs both modes and independently selected uncertainty policies,
including representative real scans, zero counts, missing bins, combination,
malformed/partial input, refusal of existing output, overwrite and source
protection. It compares pre-serialization CSV arrays (angles, intensities,
sigmas, masks and contribution counts), GSAS/RAW/CSV bytes, uniform-grid/padding
invariants, metadata content, and covariance arrays/metadata. No numerical
tolerance is added to make cross-runtime differences pass.

Expected differences in validation paths, runtime versions and creation times
are retained explicitly in the comparison report. Compressed NPZ container
hashes may differ; their arrays and metadata are compared separately. These
exceptions do not suppress differences in scientific arrays or GSAS records.
Portable repository unit tests also run in the browser. Their report lists
skips and explicitly omitted native-only hard-link/Fortran checks; the native
Fortran oracle remains independent evidence, never a browser dependency.

Important evidence files under `artifacts/pyodide-validation/`:

- `manifest.json`: fixture/source hashes and original fixture provenance.
- `native-baseline.json`, `native-summary.json`: native reference and summary.
- `filesystem.json`: observed browser runtime and filesystem capabilities.
- `browser-validation.json`: browser results, exact comparisons, portable test
  log, failures, skips and omissions.
- `browser-upload.json` / `browser-portable.json`: additional reports when
  those evidence kinds are explicitly saved.
- `ncnr-complete-browser.json`: directly fetched, hash-verified NCNR scans and
  separate browser conversion summaries.
- `adapter-tests.log`: nine passing native adapter safety tests.
- `source-integrity.json`: unchanged scientific-source hashes against the
  imported release.
- `sigma-difference-analysis.json`: native/Chrome/Node operation-level diagnosis
  of the retained one-ULP comparison difference.

## Observed results — November 12, 2026 (US Eastern)

The actual Chrome/Pyodide run completed all **15 conversion cases**. **14 matched
the native reference exactly** under the explicitly recorded metadata/container
exceptions above. All **10 safety checks passed**, with sources unchanged.
Both default modes and the representative real-data cases matched; conditional
covariance arrays matched in the checked cases.

One optional combination, **correct mode with `--uncertainty legacy-linear`**,
has a recorded one-ULP difference in one pre-serialization sigma:
`5.500000000092105` in the browser versus `5.500000000092106` natively, an absolute
difference of `8.881784197001252e-16`. Its angles, intensities, validity mask,
contribution counts and GSAS bytes matched. CSV bytes and their metadata hash
differ because the sigma differs. The report therefore retains `passed: false`
for the exact-comparison matrix. No tolerance or algorithm was changed to hide
this difference; do not report all cases as bitwise identical. Native Python/
NumPy versions were 3.14.5/2.4.3, versus browser 3.14.2/2.4.6.

Operation-level diagnostics isolated the first difference to scalar power in
`bt1modern/reduce.py:207`, `float(np.sum(scaled_noise) ** 2)`, after identical
summed sigmas. Pyodide returns a variance one binary64 ULP below native;
reciprocal weighting propagates it into the final sigma. Square-root controls
agree for their respective inputs. The underlying compiled math-library,
compiler or version cause has not been independently isolated. Scientific
code, thresholds and the original comparison report remain unchanged.

The portable browser suite ran **112 tests: 110 passed, two skipped**, with no
failures/errors. The two skipped tests require native external fixture paths.
Two additional native hard-link tests and the compiled Fortran differential
class were explicitly omitted; duplicate-path and symlink source protection
were checked separately. The complete native baseline remains **126 passing
tests, no skips**. The browser adapter's separate native safety suite passed
all **nine tests**. These are distinct scopes of evidence.

The production `dist/` build was also exercised in Chrome through normal UI
controls. It fetched all seven listed NCNR scans with SHA-256 verification,
quick-converted the latest complete `Mn5Si006.bt1`, and saved a GSAS file through
Chrome's normal Save dialog. Native re-reading confirmed one bank and 3300
points. Selecting `Mn5Si002.bt1` plus `Mn5Si001.bt1` produced the named
`Mn5Si_low_temperature` combination, one bank/3300 points and five download
files. A `Mn5Si002.bt1` + `Mn5Si006.bt1` combination was refused for mixed
temperature without an explicit override. Reload restored all seven inputs
and both result sets from IndexedDB.

The deployed site was then tested independently in Chrome. Runtime loading and
direct NCNR retrieval verified all seven source hashes. The latest complete
scan `Mn5Si006.bt1` produced one bank/3300 points and four output files. A normal
browser download was parsed natively and had the same SHA-256 as the validated
local GSAS output. Selecting the suggested `Mn5Si002.bt1`/`Mn5Si001.bt1` group
did not itself run a conversion; an explicit combined conversion produced
`Mn5Si_low_temperature`, one bank/3300 points and five outputs. Reload restored
seven inputs and two results (about 1.1 MiB) from the public origin's IndexedDB.

## Direct NCNR retrieval

Direct browser retrieval was exercised against
[NCNR's Messegee JSON-LD catalog](https://ncnr.nist.gov/pub/ncnrdata/bt1/202610/Messegee/?format=jsonld).
The client checks filenames/URLs, byte counts and SHA-256 values against the
catalog before inspecting acquisitions with the existing converter. If a
growing file changes during download, it refreshes the listing and retries
once, then reports failure if the snapshot is still inconsistent.

The observed browser run fetched and verified `Mn5Si005.bt1` and
`Mn5Si006.bt1`, confirmed **201/201 points** in each, and converted them
separately in default correct/independent mode. Each produced **3300 valid
points and one GSAS bank**, with RAW/GSAS/CSV/JSON output available. Their
recorded mean temperatures were approximately 80 K and 250 K; they were not
combined. Evidence is in `ncnr-complete-browser.json`.

During the live-site check on November 12, `Mn5Si007.bt1` was an incomplete
**174/201-point snapshot**, with NCNR modification time **8:54:45 PM EST**.
The quick conversion therefore chose complete `Mn5Si006.bt1`. These are
observed snapshots; the growing acquisition may change after this check.

A catalog entry being newest does not establish a complete acquisition. The
UI inspects scan completeness and keeps incomplete prefixes distinct; valid
partial prefixes now convert by default in both modes, with a strict option.
Combination remains
explicit and subject to the existing compatibility checks. The experiment
directory is currently fixed in `ncnr.mjs`; this is not a search of all NCNR
experiments. Retrieval requires access to NCNR, and newer server contents must
be inspected afresh rather than inferred from this recorded snapshot.

## Scientific limits

Browser parity does not establish scientific equivalence to every historical
Fortran build or validate instrument calibration. The uncertainty assumptions
and limitations in `../PYTHON_MODES.md` still apply: monitor/calibration
uncertainty is not propagated, covariance is conditional on observed variances
and fixed weights, ordinary GSAS fitting does not consume the exported
covariance automatically, and the 60-prime instrument profile remains
unvalidated. Legacy float32 operation boundaries, snapping/masks, and integer
serialization retain their documented meaning. GSAS zero-weight gaps and blank
record padding are preserved in both modes; FullProf DAT uses explicit surviving
angles and omits invalid bins as described above.
