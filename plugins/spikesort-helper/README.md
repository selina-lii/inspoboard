# Spike sort helper (lab)

The Inspoboard panel of `neuropy.spikesort_helper` (NeuroPy): before spike sorting.

- **Recordings as boards**: each Open Ephys session under a data folder becomes boards in a vault: session → record
  node → recording → its files. A rescan keeps your notes and where you moved the cards.
- **Join a record node**: all recordings of a record node in `joined/continuous.dat` (for Kilosort), with
  `structure.oebin` and `boundaries.csv`.
- **Bad windows**: `joined/<session>.artifact.npy` (a NeuroPy `Epoch`): automatic (LFP z-score), your own lines
  `start-stop reason` from each recording's "Bad windows" note, and the joins. Optional: `silenced/` with them zeroed.

The code is NeuroPy's: this plugin only calls it (`main.py`).

## Build and install

It is not in the releases: build it on each computer (macOS or Linux), from the repo folder.

```sh
npm run plugins -- spikesort-helper --install <plugins folder>
NEUROPY_PYTHON=/path/to/env/bin/python npm run plugins -- spikesort-helper --install <plugins folder>
```

The plugins folder is the one in the app: Settings → Plugins. The build uses the Python of the NeuroPy environment:
`NEUROPY_PYTHON`, else the first of `~/miniforge3`, `~/mambaforge`, `~/miniconda3`, `~/anaconda3`, `~/.conda` (each
`envs/NeuroPy2/bin/python`). It writes `run` (`main.py` with that Python in its first line) and puts into
`plugin.json` the folders that the plugin must read: the environment and the NeuroPy code. Without a Python, the build
says SKIPPED and how to set `NEUROPY_PYTHON`. Then, in the app: Plugin store → Spike sort helper.

Linux (also RHEL 8 with the Flatpak): the same command. Node.js must be on the computer (`node -v`). The Flatpak can
read all folders of the computer, so the Python and the recordings can be anywhere.

## What it can reach

On macOS it runs in the plugin sandbox (docs/PLUGIN-PROTOCOL-2.md section 7.6, `data: "folders"`). On Linux there is
no sandbox: it runs as a program of yours, and the app still gives it only the folders that you choose in its panel.

- macOS: in the Plugin store, **Allow** the two folders that it asks for (read only: Python and NeuroPy).
- In its panel, **Choose…** each folder: the data folder (read), the vault and the record node (read and write).
- Nothing else: no other files, no network, no other vault. The app refuses a folder of the app, and a write in a vault
  that is open in the app (close it first). The tool also writes only in an empty folder or in a vault that it made.
- **Stop** does not stop NeuroPy in the middle of a step: the step finishes.
