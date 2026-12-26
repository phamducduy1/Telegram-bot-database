import { useState } from "react";
import { FileText, Share2, Trash2, Type } from "lucide-react";
import { removeShare, shareText } from "../lib/shares";
import ShareForm, { CopyButton } from "./ShareForm";
import { Button, ErrorText } from "./ui";

const ShareRow = ({ share, onChange }) => {
    const [error, setError] = useState("");
    const [working, setWorking] = useState(false);
    const Icon = share.file_id ? FileText : Type;

    const remove = async () => {
        setError("");
        setWorking(true);
        try {
            await removeShare(share);
            await onChange();
        } catch (err) {
            setError(err.message);
            setWorking(false);
        }
    };

    return (
        <li className="bg-gray-800 rounded p-3 space-y-2" data-testid="share">
            <div className="flex items-center gap-2">
                <Icon className="w-5 h-5 shrink-0 text-gray-400" />
                <div className="flex-1 min-w-0">
                    <p className="truncate text-sm font-semibold" title={share.label}>
                        {share.label}
                    </p>
                    <p className="text-xs text-gray-400">
                        Stops working {new Date(share.expires_at * 1000).toLocaleString()}
                    </p>
                </div>
                {share.link && <CopyButton text={share.link} label="Copy link" />}
                <Button aria-label={`Stop sharing ${share.label}`} disabled={working} onClick={remove}>
                    <Trash2 className="w-4 h-4" />
                </Button>
            </div>
            <ErrorText>{error}</ErrorText>
        </li>
    );
};

const Sharing = ({ session, shares, error, onChange }) => {
    const [text, setText] = useState("");

    return (
        <section className="space-y-4">
            <h2 className="text-lg font-bold flex items-center gap-2">
                <Share2 className="w-5 h-5 text-blue-300" />
                Shared links
            </h2>
            <div className="bg-gray-800 rounded p-3">
                <ShareForm
                    disabled={!text.trim()}
                    create={async (days) => {
                        const link = await shareText(session, text, days);
                        setText("");
                        onChange();
                        return link;
                    }}
                >
                    <textarea
                        aria-label="Text to share"
                        placeholder="Type or paste text to share"
                        rows={3}
                        className="w-full rounded bg-gray-900 border border-gray-600 px-2 py-1 text-sm pointer-coarse:text-base pointer-coarse:py-2"
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                    />
                </ShareForm>
            </div>
            <ErrorText>{error}</ErrorText>
            {shares?.length > 0 && (
                <ul className="space-y-2">
                    {shares.map((share) => (
                        <ShareRow key={share.id} share={share} onChange={onChange} />
                    ))}
                </ul>
            )}
        </section>
    );
};

export default Sharing;
