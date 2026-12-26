import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import AuthScreen from "./components/AuthScreen";
import FileRetrieve from "./components/FileRetrieve";
import FileUpload from "./components/FileUpload";
import PasswordForm from "./components/PasswordForm";
import RecoveryKey from "./components/RecoveryKey";
import { Button } from "./components/ui";
import { setUnauthorizedHandler } from "./lib/api";
import { logout, resume } from "./lib/session";
import { getTransfers, isBusy, listFiles, reset, subscribe } from "./lib/transfers";

// Invite links look like /#invite=TOKEN. The part after # is never sent to
// the server when the page loads, so it stays out of request logs.
const INVITE = new URLSearchParams(location.hash.slice(1)).get("invite");

function App() {
    const [session, setSession] = useState(undefined); // undefined = checking
    const [invite, setInvite] = useState(INVITE);
    const [newKey, setNewKey] = useState(null);
    const [notice, setNotice] = useState("");

    useEffect(() => {
        setUnauthorizedHandler(() => {
            reset();
            setSession(null);
            setNotice("You were logged out. Log in again to continue.");
        });
        resume()
            .then((saved) => setSession(INVITE ? null : saved))
            .catch((err) => {
                setNotice(err.message);
                setSession(null);
            });
    }, []);

    if (session === undefined) return <div className="min-h-screen bg-gray-900" />;
    if (!session) {
        return (
            <AuthScreen
                invite={invite}
                notice={notice}
                onRecoveryKey={setNewKey}
                onSession={(s) => {
                    history.replaceState(null, "", "/");
                    setInvite(null); // used up
                    setNotice("");
                    setSession(s);
                }}
            />
        );
    }
    if (newKey) {
        return <RecoveryKey username={newKey.username} recoveryKey={newKey.key} onDone={() => setNewKey(null)} />;
    }
    return (
        <Storage
            session={session}
            onLogout={async () => {
                reset();
                await logout();
                setSession(null);
            }}
        />
    );
}

function Storage({ session, onLogout }) {
    const [files, setFiles] = useState(null);
    const [error, setError] = useState("");
    const [changingPassword, setChangingPassword] = useState(false);
    const transfers = useSyncExternalStore(subscribe, getTransfers);

    const refresh = useCallback(async () => {
        try {
            setFiles(await listFiles(session));
            setError("");
        } catch (err) {
            setError(err.message);
        }
    }, [session]);

    useEffect(() => {
        refresh();
        const warn = (e) => isBusy() && e.preventDefault();
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [refresh]);

    const pending = useMemo(
        () => (files ?? []).filter((f) => f.status === "uploading" && f.meta && !f.meta.folder),
        [files]
    );

    return (
        <div className="min-h-screen bg-gray-900 text-gray-100">
            <header className="max-w-6xl mx-auto p-4 flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold flex-1">Storage</h1>
                <span className="text-sm text-gray-400">{session.username}</span>
                <Button onClick={() => setChangingPassword((v) => !v)}>Change password</Button>
                <Button
                    onClick={() => {
                        if (!isBusy() || confirm("Transfers are still running. Log out anyway?")) onLogout();
                    }}
                >
                    Log out
                </Button>
            </header>
            <main className="max-w-6xl mx-auto p-4 space-y-6">
                {changingPassword && (
                    <PasswordForm username={session.username} onClose={() => setChangingPassword(false)} />
                )}
                <div className="grid md:grid-cols-2 gap-8 items-start *:min-w-0">
                    <FileUpload session={session} pending={pending} transfers={transfers} onChange={refresh} />
                    <FileRetrieve files={files} error={error} transfers={transfers} onChange={refresh} />
                </div>
            </main>
        </div>
    );
}

export default App;
