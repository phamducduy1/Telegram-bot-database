import { RotateCcw, X } from "lucide-react";
import { cancel, dismiss, retry } from "../lib/transfers";
import { Button, formatBytes } from "./ui";

const LABEL = { queued: "Waiting", done: "Done", cancelled: "Cancelled", error: "Failed" };
const BAR = { done: "bg-green-500", error: "bg-red-500", cancelled: "bg-gray-500" };

const TransferList = ({ transfers }) => (
    <ul className="space-y-2">
        {transfers.map((t) => {
            const running = t.state === "active" || t.state === "queued";
            const percent = t.total ? Math.floor((t.loaded / t.total) * 100) : t.state === "done" ? 100 : 0;
            return (
                <li key={t.id} className="bg-gray-800 rounded p-3 space-y-2" data-testid={t.kind} data-state={t.state}>
                    <div className="flex items-center gap-2">
                        <span className="truncate flex-1 text-sm" title={t.name}>
                            {t.name}
                        </span>
                        <span className="text-xs text-gray-400 whitespace-nowrap">
                            {LABEL[t.state] ?? `${percent}%`} · {formatBytes(t.total)}
                        </span>
                        {(t.state === "error" || t.state === "cancelled") && (
                            <Button onClick={() => retry(t.id)}>
                                <RotateCcw className="w-3 h-3" />
                                Retry
                            </Button>
                        )}
                        <Button
                            aria-label={running ? `Cancel ${t.name}` : `Dismiss ${t.name}`}
                            onClick={() => (running ? cancel : dismiss)(t.id)}
                        >
                            {running ? "Cancel" : <X className="w-4 h-4" />}
                        </Button>
                    </div>
                    <progress className="sr-only" value={percent} max="100" aria-label={t.name} />
                    <div className="bg-gray-700 rounded h-1.5 overflow-hidden" aria-hidden="true">
                        <div className={`h-full ${BAR[t.state] ?? "bg-blue-500"}`} style={{ width: `${percent}%` }} />
                    </div>
                    {(t.error || t.note) && (
                        <p className={`text-xs break-words ${t.error ? "text-red-400" : "text-yellow-300"}`}>
                            {t.error || t.note}
                        </p>
                    )}
                </li>
            );
        })}
    </ul>
);

export default TransferList;
