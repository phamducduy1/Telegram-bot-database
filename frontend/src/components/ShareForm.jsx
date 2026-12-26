import { useState } from "react";
import { Check, Copy, Link } from "lucide-react";
import { Button, ErrorText } from "./ui";

export const CopyButton = ({ text, label = "Copy", ...props }) => {
    const [state, setState] = useState("");
    return (
        <Button
            onClick={async () => {
                try {
                    await navigator.clipboard.writeText(text);
                    setState("Copied");
                } catch {
                    setState("Copy failed");
                }
                setTimeout(() => setState(""), 2000);
            }}
            {...props}
        >
            {state === "Copied" ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            <span aria-live="polite">{state || label}</span>
        </Button>
    );
};

// Picks how long a link lasts, creates it and shows it once ready.
const ShareForm = ({ create, disabled, children }) => {
    const [days, setDays] = useState(7);
    const [link, setLink] = useState("");
    const [error, setError] = useState("");
    const [working, setWorking] = useState(false);

    const submit = async (e) => {
        e.preventDefault();
        setError("");
        setLink("");
        setWorking(true);
        try {
            setLink(await create(days));
        } catch (err) {
            setError(err.message);
        } finally {
            setWorking(false);
        }
    };

    return (
        <form onSubmit={submit} className="space-y-2">
            {children}
            <div className="flex flex-wrap items-center gap-2">
                <label className="text-sm text-gray-300 flex-1">
                    Link works for{" "}
                    <select
                        className="rounded bg-gray-900 border border-gray-600 px-2 py-1 pointer-coarse:text-base pointer-coarse:py-2"
                        value={days}
                        onChange={(e) => setDays(Number(e.target.value))}
                    >
                        <option value={1}>1 day</option>
                        <option value={7}>7 days</option>
                        <option value={30}>30 days</option>
                    </select>
                </label>
                <Button type="submit" look="primary" disabled={working || disabled}>
                    <Link className="w-4 h-4" />
                    Create link
                </Button>
            </div>
            {link && (
                <div className="flex gap-2">
                    <input
                        readOnly
                        aria-label="Share link"
                        className="flex-1 min-w-0 rounded bg-gray-900 border border-gray-600 px-2 py-1 text-sm pointer-coarse:text-base pointer-coarse:py-2"
                        value={link}
                        onFocus={(e) => e.target.select()}
                    />
                    <CopyButton text={link} />
                </div>
            )}
            <ErrorText>{error}</ErrorText>
        </form>
    );
};

export default ShareForm;
