# BT-1 conversion in Python — v0.3.0

This is the standalone local development project. Start with
[LOCAL_SETUP.md](LOCAL_SETUP.md) for the Mac environment, commands and evidence
locations. The project began with the validated v0.3.0 release;
[SOURCE_PROVENANCE.json](SOURCE_PROVENANCE.json) records the original import's
source and hashes. Subsequent changes are tracked in Git and the handoff.

The converter also runs in a browser through a local Pyodide Web Worker. See
[the browser UI, setup and validation notes](browser/README.md) for installation,
direct NCNR retrieval, the static GitHub Pages build, and the measured parity
results (including one recorded one-ULP difference in an optional uncertainty
configuration). The browser identifies combined pattern downloads separately
from individual prepared RAW files, verifies input provenance before offering
downloads, and adds a FullProf XYDATA `.dat` export. Its no-interpolation/gap
policy and FullProf reader weighting limitations are documented there. The
CLI accepts per-input cutoff overrides, converts valid partial scans by default,
and adds raw counts before reduction when scans are explicitly combined.

The separate **Explore pattern** tab provides CMPR-style inspection of converted
or imported patterns, with editable space groups and lattice parameters and
calculated HKL position overlays. It uses all 230 space-group types, including
530 settings and their systematic absences. Pick measured peaks, assign HKLs,
preview a fitted lattice, or import CIF cells for multiple phase overlays.
Temperature-series tools compare scans in a waterfall and plot regional peak
positions or integrated intensities versus temperature. Pattern differences
support explicit reference scaling, gap-aware alignment and uncertainty export.
This independent viewer does not change conversion results; its ticks predict
positions, not intensities or phase identity.
See [the explorer guide](browser/README.md#explore-pattern).

Both **correct** and **legacy** modes execute entirely in Python and NumPy. No
compiler, Fortran executable, subprocess, network or authentication is used for
conversion. Compiled Fortran is used only as an independent regression-test
oracle. Requires Python 3.10+ and NumPy.

Original Box programs, acquisition files and the earlier v0.1.0/v0.2.0 releases
are preserved. This release implements the requested Python modes; the earlier
native-wrapper implementation is archived as historical validation material.

## Two modes

Correct mode is the default:

```sh
python3 bt1convert.py convert /path/Mn5Si002.bt1 \
  --mode correct --out-dir outputs/correct --covariance
```

Legacy mode reproduces the historical numerical procedure in Python:

```sh
python3 bt1convert.py convert /path/Mn5Si002.bt1 \
  --mode legacy --out-dir outputs/legacy
```

Corrected error propagation can also be used with legacy geometry/arithmetic:

```sh
python3 bt1convert.py convert /path/Mn5Si002.bt1 \
  --mode legacy --uncertainty independent --out-dir outputs/legacy_corrected_errors
```

| Choice | Correct mode | Legacy mode |
|---|---|---|
| Runtime | Python + NumPy | Python + NumPy |
| Arithmetic | float64 | Explicit historical float32 operation boundaries |
| Default uncertainty | Squared interpolation weights | Original linear interpolation of sigma |
| Angle selection | Actual enclosing measured interval | Historical snapping and current/following interval |
| Endpoints | Valid exact endpoints included | Historical final interval/mask rules |
| Zero counts | One-count raw variance floor before scaling | Final sigma=1 after detector/monitor scaling |
| PROPREP cutoff | Keep recorded M4 at/above cutoff | Historical float32/NINT cutoff |
| GSAS numeric fields | Fractional values retained where representable | Historical integer F8.0 rounding |
| Covariance export | Optional, independent-variance mode | Unavailable |

`--uncertainty independent|legacy-linear` is independent of the mode. Thus the
statistical correction can be studied without simultaneously changing geometry.
Legacy means the **official historical GFORMAT**, not the reciprocal-r expression
in the locally modified Box `gformat3.f` or the duplicated normalization in
`powpref3.py`.

Legacy mode enables detector-background matching and final count rescaling by
default, matching bare historical GFORMAT. Each operation can be disabled
independently in the browser or CLI:

| Legacy CLI settings | Original GFORMAT settings |
|---|---|
| No additional switches | No additional switches |
| `--no-legacy-background` | `-o` |
| `--no-legacy-rescale` | `-r` |
| Both switches above | `-or` (the converter's previous default) |

`--legacy-background` and `--legacy-rescale` remain explicit on switches.
These switches apply only to legacy mode; correct mode remains the default
conversion mode and is unchanged. For an original-Fortran comparison, retain
legacy's default `legacy-linear` uncertainty and use the same preparation cutoff.
The converter's M4 cutoff still defaults to 1 degree; original interactive
PROPREP prompts with 3 degrees. Absorption correction is outside this wrapper's
scope. JSON records the applied switches, detector offsets and rescale factor.

## Uniform-grid outputs

Both modes default to **one uniformly spaced GSAS CONST ESD BANK**, including
missing bins as `(I, sigma) = (0, 0)` zero-weight placeholders. Missing observations
are never fabricated or silently removed from the grid. Final record padding is
blank, so importers cannot create extra points from unused fields.

For each input the CLI writes:

- `.raw`: prepared detector counts and calibration, unless `--no-raw` is given.
- `.gsas`: the uniform combined-detector pattern.
- `.csv`: pre-serialization angle, intensity, sigma, mask and contribution count.
  Correct mode retains float64; legacy preserves its internally rounded float32
  values promoted exactly to float64. Legacy CSV therefore retains fractions that
  its integer GSAS file intentionally discards.
- `.json`: mode, uncertainty, policies, source/output hashes, calibration metadata,
  validity masks, quantization and limitations.
- `.covariance.npz`, optionally in correct independent mode: a sparse factor F
  describing conditional covariance C=F@F.T.

The browser also provides FullProf `.dat` output derived from valid CSV rows;
this is a browser export, not a new native CLI backend. It preserves the exact
X/intensity/sigma tokens, omits invalid bins, and uses `INSTRM=10` with
`INTER 1 1 0 0` to avoid interpolation. FullProf 8.50 can change weighting for
valid nonpositive intensities, which the exporter preserves and flags. See
[the FullProf export contract](browser/README.md#fullprof-dat-export) before
using it for fitting.

The Python writer does not generate an instrument calibration. Supply a measured
profile with `--instrument-file /path/calibrated.inst`; this copies/references the
file without validating it. The current 60-prime resolution profile still needs
independent validation.

A uniform grid does not guarantee identical weighting in every crystallographic
program. GSAS-II's legacy ESD reader ignores nonpositive intensities even with a
positive sigma. Codes that do not accept zero-weight holes need explicit excluded
ranges. These cases are reported in metadata. Legacy publication rejects a
positive intensity whose sigma would round to zero, rather than inventing an ESD;
use correct mode's fractional output for that case.

Correct mode can opt into the previous segmented export with `--gap-policy split`.
Legacy mode requires uniform publication. Both modes refuse existing output
files unless `--overwrite` is explicit, and protect input paths, symlinks and
hardlinks even then. Sources are hashed before parsing and again before output
publication; changing inputs abort publication. Multiple-file publication is not
a single filesystem transaction.

## Inputs and combining scans

Inspect without reducing:

```sh
python3 bt1convert.py inspect /path/Mn5Si002.bt1
```

`.bt1` and prepared `.raw` inputs are supported. BT-1 conversion requires NEUT
monitor-preset counting. RAW does not establish acquisition completeness,
temperature or counting mode; unknown information is never invented. Detector
scale and monitor factors are treated as exact.

Multiple inputs are reduced separately unless combination is explicit:

```sh
python3 bt1convert.py convert /path/Mn5Si001.bt1 /path/Mn5Si002.bt1 \
  --mode legacy --combine low_temperature --out-dir outputs/combined
```

`--combine` defaults to `--combine-method sum`: add integer detector counts,
then reduce the resulting acquisition once, following the PROPREP `-s` →
GFORMAT workflow. Counts are summed only on the common aligned measured range
of each detector. Unmatched leading/trailing points are excluded and reported;
missing observations are never filled. A negative count in any input masks that
pooled observation. The summed monitor is recorded as the total exposure; it
does not divide the result back to the first scan's intensity scale. The output
includes a combined `.raw` file as well as each prepared input RAW.

Sum requires matching detector calibrations and verified instrument metadata,
including all four collimations and monochromator mosaic. Prepared RAW alone
lacks that metadata, so use the original BT-1 inputs for raw-count combination.
Duplicate inputs and measured temperature differences are checked; more than
1 K difference requires `--allow-mixed-temperature`. These checks do not establish
sample/field/state equivalence, and partial snapshots of the same acquisition
must not be added together as if they were independent scans.

Choose `--combine-method weighted` for the previous monitor-normalized
inverse-variance combination (GFORMAT `-s`). Its normalization monitor comes
from the first scan. Weighted combination accepts prepared RAW; legacy weighted
combination retains its identical per-detector-grid requirement.

`--cutoff 1` is the default; older instructions used 3 degrees. Confirm the
appropriate low-angle acceptance. The cutoff uses the acquisition's **M4 motor
angle in degrees for detectors 1–3**, not a lower bound on the final pattern's
2θ axis. For example, `--cutoff 1.9` selects the requested direct-beam cut for
all BT-1 inputs. The browser exposes this per scan and can apply a value to
selected BT-1 scans together; new scans still start at 1°.

The CLI also accepts repeatable per-input overrides:

```sh
python3 bt1convert.py convert /path/Mn5Si001.bt1 /path/Mn5Si002.bt1 \
  --cutoff 1 --input-cutoff /path/Mn5Si001.bt1=1.9 \
  --mode correct --combine low_temperature --out-dir outputs/combined_cutoff
```

Each override must name one of the selected BT-1 inputs. Prepared RAW files
cannot be cut again through this option. Every input's preparation metadata
records its requested cutoff and the number of leading points removed per bank.
Raw-count combination intersects the prepared detector ranges in both modes;
different cutoffs can therefore exclude additional leading points from the
less-trimmed input. The JSON records the actual common range and source slices.
For weighted combination, correct mode accepts differing prepared starts and
legacy mode still requires identical grids. Requested cutoffs are preserved.

`--keep-detector1` and repeated
`--drop-detector N` select preparation masks. Both modes convert a valid
contiguous incomplete prefix by default and report recorded/planned points and
the partial-acquisition warning. Use `--require-complete` to reject partial
files; `--allow-partial` remains a compatibility alias for the default.
Neither mode fills missing interior acquisition rows.

Legacy rejects arbitrary `--step`, `--monitor`, alternate endpoint/zero-count
rules and covariance instead of silently ignoring them. Correct mode supports
these explicit choices; `--endpoint fortran` in correct mode changes only its
endpoint rule and does not reproduce full legacy behavior.

## Code, validation and limits

The implementation is heavily documented in `bt1modern/legacy.py`, the
`prepare_legacy_bt1` function in `bt1modern/io.py`, the GSAS writers in
`bt1modern/gsas.py`, and the mode/publication logic in `bt1modern/cli.py`.

See **[PYTHON_MODES.md](PYTHON_MODES.md)** for the numerical contract and deliberate
publication differences, and **[PYTHON_VALIDATION.md](PYTHON_VALIDATION.md)** for
measured exactness, test coverage and commands. No equivalence claim is made
beyond the recorded compiler/source/input/flag comparisons. Historical validation
material remains in the original release archive; [VALIDATION.md](VALIDATION.md)
links to that evidence. Generated data and compiled oracle artifacts are excluded
from this project's Git history.

Run runtime and unit checks without Fortran:

```sh
python3 -m unittest discover -s tests -p '*test*.py' -v
```

Compiler-dependent differential tests are optional oracle checks, never a runtime
fallback. With the audited source and fixture paths available, follow the complete
commands in `PYTHON_VALIDATION.md` to include them.

Independent error propagation is conditional on observed variances and fixed
averaging weights, not an exact low-count Poisson model. Interpolation correlations
remain even when the marginal variance is corrected. Correct-mode NPZ files retain
a conditional covariance factor; ordinary GSAS fitting does not automatically use
it. Calibration and monitor uncertainty, absorption, five-detector acquisition and
time-preset normalization are not modeled.
