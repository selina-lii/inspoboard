// The running plugin job (a translation, a conversion): a small chip at the bottom of the window, with its progress and
// a Cancel button. It shows in all views, so a long job can be cancelled without the plugin menu.
// "Ask the vault" has its own Stop button: its calls ("action" jobs) do not show here.

import { X } from "lucide-react";
import { usePlugins } from "./pluginsContext";
import "./plugins.css";

export function PluginJobChip() {
  const plugins = usePlugins();
  const job = plugins.job;
  if (job === null || job.kind !== "transform") return null;
  const title = plugins.plugins.find((plugin) => plugin.name === job.plugin)?.details?.title ?? job.plugin;
  return (
    <div className="plugin-job-chip" role="status">
      <span className="plugin-job-chip-title" translate="no">
        {title}
      </span>
      <progress max={Math.max(1, job.total)} value={job.done} />
      <span className="muted">{job.label !== "" ? job.label : `${Math.floor(job.done)} / ${job.total}`}</span>
      <button className="icon-button small" data-tip="Cancel" onClick={plugins.cancel}>
        <X size={14} />
      </button>
    </div>
  );
}
