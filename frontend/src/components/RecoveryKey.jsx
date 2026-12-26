import { useState } from "react";
import { Button } from "./ui";

const RecoveryKey = ({ username, recoveryKey, onDone }) => {
    const [saved, setSaved] = useState(false);

    const save = () => {
        const url = URL.createObjectURL(
            new Blob([`Storage recovery key for ${username}\n\n${recoveryKey}\n`], { type: "text/plain" })
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = `storage-recovery-key-${username}.txt`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
    };

    return (
        <main className="min-h-screen bg-gray-900 text-gray-100 flex items-center justify-center p-4">
            <div className="w-full max-w-md space-y-4">
                <h1 className="text-2xl font-bold">Save your recovery key</h1>
                <p className="text-gray-300">
                    Your files are encrypted, so nobody can reset your password for you. If you forget it,
                    this key is the only way back in. It won't be shown again.
                </p>
                <p className="font-mono text-lg bg-gray-800 rounded p-4 break-words select-all" data-testid="recovery-key">
                    {recoveryKey}
                </p>
                <Button look="primary" onClick={save}>
                    Download as a text file
                </Button>
                <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
                    I've saved it somewhere safe
                </label>
                <Button disabled={!saved} onClick={onDone}>
                    Continue
                </Button>
            </div>
        </main>
    );
};

export default RecoveryKey;
