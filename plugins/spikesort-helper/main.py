# Spike sort helper: the Inspoboard plugin of neuropy.spikesort_helper (NeuroPy). Protocol 2, data "folders".
#
# The build (scripts/plugins.mjs) writes the program `run`: this file, with the NeuroPy Python in its first line.
# The plugin runs in the sandbox: it can read and write only the folders that you choose in its panel, and read the
# Python environment and the NeuroPy code (Plugins window → Allow). No network.
#
# Messages: JSON lines on stdin and stdout. stdout is for the messages only; the prints of NeuroPy go to stderr.

import json
import os
import sys
import threading
import traceback
from pathlib import Path

PROTOCOL_OUT = sys.stdout
sys.stdout = sys.stderr
HERE = Path(os.environ.get("INSPOBOARD_PLUGIN_DIR", Path(__file__).resolve().parent))
# No HOME in the sandbox: caches go into the plugin folder.
os.environ.setdefault("MPLCONFIGDIR", str(HERE / ".cache" / "matplotlib"))
os.environ.setdefault("TMPDIR", str(HERE / ".cache" / "tmp"))
for cache in ("MPLCONFIGDIR", "TMPDIR"):
    Path(os.environ[cache]).mkdir(parents=True, exist_ok=True)

LOCK = threading.Lock()


def send(message):
    with LOCK:
        PROTOCOL_OUT.write(json.dumps(message, ensure_ascii=False) + "\n")
        PROTOCOL_OUT.flush()


def progress(label):
    send({"method": "progress", "params": {"label": label}})


def info():
    data = {"key": "root", "kind": "folder", "label": "Data folder (Open Ephys sessions)", "required": True}
    vault = {"key": "vault", "kind": "folder", "write": True, "label": "Vault folder for the boards (empty, or made by this tool)", "required": True}
    node = {"key": "node", "kind": "folder", "write": True, "label": "Record node folder (\"Record Node …\")", "required": True}
    return {
        "title": "Spike sort helper",
        "description": "Before spike sorting: Open Ephys recordings as boards, a record node's recordings joined into one file, and the bad windows for NeuroPy.",
        "tools": [
            {
                "id": "scan",
                "title": "Recordings as boards",
                "inputs": [data, vault],
                "output": "results",
                "places": ["panel"],
            },
            {
                "id": "join",
                "title": "Join a record node",
                "inputs": [node, {"key": "stream", "kind": "choice", "label": "Stream", "default": "0", "choices": [{"value": str(n), "label": f"Stream {n}"} for n in range(4)]}],
                "output": "results",
                "places": ["panel"],
            },
            {
                "id": "bad",
                "title": "Bad windows",
                "inputs": [
                    node,
                    {"key": "vault", "kind": "folder", "label": "Vault with your \"Bad windows\" notes (optional)"},
                    {"key": "silence", "kind": "choice", "label": "Silenced copy", "default": "no", "choices": [{"value": "no", "label": "No"}, {"value": "yes", "label": "Also write silenced/ (bad windows set to zero)"}]},
                    {"key": "thresh", "kind": "choice", "label": "Threshold (z-score)", "default": "4", "choices": [{"value": v, "label": v} for v in ("3", "4", "5", "6")]},
                ],
                "output": "results",
                "places": ["panel"],
            },
        ],
    }


def folder(inputs, key, required=True):
    text = (inputs.get(key) or "").strip()
    if not text:
        if required:
            raise ValueError(f"Choose the folder: {key}.")
        return None
    path = Path(text)
    if not path.is_dir():
        raise ValueError(f"{text} is not a folder.")
    return path


def own_vault(path: Path) -> None:
    """The vault folder must be empty, or a vault that this tool made (its root id comes from its path)."""
    from neuropy.spikesort_helper.vault import rid

    meta = path / "vault.json"
    if meta.exists():
        root = json.loads(meta.read_text()).get("root")
        if root != rid("root", path):
            raise ValueError(f"{path} is a vault that this tool did not make. Choose an empty folder: the tool never writes in your other vaults.")
    elif any(entry.name not in (".DS_Store",) for entry in path.iterdir()):
        raise ValueError(f"{path} is not empty and not a vault of this tool. Choose an empty folder.")


def scan(inputs):
    root, vault = folder(inputs, "root"), folder(inputs, "vault")
    own_vault(vault)
    progress("Reading the recordings…")
    from neuropy.spikesort_helper.vault import to_vault

    sessions = to_vault(root, vault)
    results = []
    for s in sessions:
        recordings = sum(len(n.recordings) for n in s.nodes)
        body = "\n".join(f"- {n.path.name}: {len(n.recordings)} recordings" for n in s.nodes)
        results.append({"title": s.path.name, "subtitle": f"{len(s.nodes)} record nodes · {recordings} recordings", "body": body, "tags": [n.path.name for n in s.nodes]})
    summary = f"{len(sessions)} session{'' if len(sessions) == 1 else 's'} written into {vault}. Open that vault in Inspoboard (a rescan keeps your notes and where you moved the cards)." if sessions else f"No Open Ephys session (\"Record Node …\" folder) in {root}."
    return {"summary": summary, "results": results}


def join(inputs):
    node = folder(inputs, "node")
    progress("Joining the recordings (this can take minutes)…")
    import pandas as pd
    from neuropy.spikesort_helper.concat import join as join_node

    out = join_node(node, int(inputs.get("stream") or 0))
    edges = pd.read_csv(out / "boundaries.csv")
    results = [
        {
            "title": str(row.recording),
            "subtitle": f"{row.start_s:.1f}–{row.stop_s:.1f} s in the joined file",
            "body": f"Started {row.wall_start}. Gap before: {row.gap_before_s:.1f} s.",
        }
        for row in edges.itertuples()
    ]
    size = (out / "continuous.dat").stat().st_size / 2**30
    return {"summary": f"{len(results)} recordings joined: {out / 'continuous.dat'} ({size:.2f} GB), with structure.oebin and boundaries.csv.", "results": results}


def bad(inputs):
    node = folder(inputs, "node")
    vault = folder(inputs, "vault", required=False)
    if not (node / "joined" / "boundaries.csv").exists():
        raise ValueError("Join this record node first (tool \"Join a record node\").")
    progress("Looking for bad windows…")
    from neuropy.core import Epoch
    from neuropy.spikesort_helper.bad import bad_windows

    out = bad_windows(node, vault, inputs.get("silence") == "yes", thresh=float(inputs.get("thresh") or 4))
    epochs = Epoch.from_file(out).to_dataframe()
    results = [
        {
            "title": f"{row.start:.2f}–{row.stop:.2f} s",
            "subtitle": row.label,
            "tags": [row.label],
            "badges": [{"text": "Auto", "tone": "info"}] if row.label == "auto" else [],
        }
        for row in epochs.itertuples()
    ]
    counts = epochs.label.value_counts()
    parts = ", ".join(f"{n} {label}" for label, n in counts.items())
    silenced = f" Silenced copy: {node / 'silenced' / 'continuous.dat'}." if inputs.get("silence") == "yes" else ""
    return {"summary": f"{len(epochs)} windows ({parts}) saved in {out}.{silenced}", "results": results}


TOOLS = {"scan": scan, "join": join, "bad": bad}


def handle(message):
    id, method, params = message.get("id"), message.get("method"), message.get("params") or {}
    try:
        if method == "info":
            result = info()
        elif method == "tool":
            tool = TOOLS.get(params.get("tool"))
            if tool is None:
                raise ValueError(f"No tool \"{params.get('tool')}\".")
            result = tool(params.get("inputs") or {})
        else:
            raise ValueError(f"Unknown method \"{method}\".")
        send({"id": id, "result": result})
    except Exception as error:  # the panel shows the message; the details go to the session log
        traceback.print_exc()
        send({"id": id, "error": {"message": str(error) or type(error).__name__}})


def main():
    for line in sys.stdin:
        try:
            message = json.loads(line)
        except ValueError:
            print(f"A line is not JSON: {line!r}", file=sys.stderr)
            continue
        if message.get("method") == "cancel":
            # NeuroPy cannot stop in the middle of a step: the running tool finishes.
            send({"id": message.get("id"), "result": None})
            continue
        threading.Thread(target=handle, args=(message,), daemon=True).start()


if __name__ == "__main__":
    main()
