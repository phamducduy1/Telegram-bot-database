import { useState } from "react";
import { login, recover, signup } from "../lib/session";
import { Button, ErrorText, Field } from "./ui";

const MIN_PASSWORD = 10;

const TEXT = {
    login: { title: "Log in", action: "Log in" },
    signup: { title: "Create your account", action: "Create account" },
    recover: { title: "Reset password", action: "Set new password" },
};

const AuthScreen = ({ invite, notice, onSession, onRecoveryKey }) => {
    const [mode, setMode] = useState(invite ? "signup" : "login");
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [repeat, setRepeat] = useState("");
    const [recoveryKey, setRecoveryKey] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const isNew = mode !== "login";

    const switchTo = (next) => {
        setMode(next);
        setError("");
        setPassword("");
        setRepeat("");
    };

    const submit = async (e) => {
        e.preventDefault();
        setError("");
        if (isNew && password.length < MIN_PASSWORD) {
            return setError(`Use at least ${MIN_PASSWORD} characters.`);
        }
        if (isNew && password !== repeat) {
            return setError("The passwords don't match.");
        }
        setBusy(true);
        try {
            if (mode === "signup") {
                const result = await signup(invite, username, password);
                onRecoveryKey({ username: result.session.username, key: result.recoveryKey });
                onSession(result.session);
            } else if (mode === "recover") {
                onSession(await recover(username, recoveryKey, password));
            } else {
                onSession(await login(username, password));
            }
        } catch (err) {
            setError(err.message || "Something went wrong");
            setBusy(false);
        }
    };

    return (
        <main className="min-h-screen bg-gray-900 text-gray-100 flex items-center justify-center p-4">
            <form onSubmit={submit} className="w-full max-w-sm space-y-4">
                <h1 className="text-2xl font-bold">{TEXT[mode].title}</h1>
                {notice && <p className="text-sm text-yellow-300">{notice}</p>}
                <Field
                    label="Username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="username"
                    autoCapitalize="none"
                    required
                    hint={mode === "signup" ? "Letters, numbers, dots, dashes and underscores" : undefined}
                />
                {mode === "recover" && (
                    <Field
                        label="Recovery key"
                        value={recoveryKey}
                        onChange={(e) => setRecoveryKey(e.target.value)}
                        autoComplete="off"
                        required
                    />
                )}
                <Field
                    label={mode === "recover" ? "New password" : "Password"}
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete={isNew ? "new-password" : "current-password"}
                    required
                />
                {isNew && (
                    <Field
                        label="Repeat password"
                        type="password"
                        value={repeat}
                        onChange={(e) => setRepeat(e.target.value)}
                        autoComplete="new-password"
                        required
                    />
                )}
                <ErrorText>{error}</ErrorText>
                <Button type="submit" look="primary" className="w-full py-2" disabled={busy}>
                    {busy ? "Please wait…" : TEXT[mode].action}
                </Button>
                <button
                    type="button"
                    className="text-sm text-blue-300 hover:underline"
                    onClick={() => switchTo(mode === "login" ? "recover" : "login")}
                >
                    {mode === "login" ? "Forgot your password?" : "Back to login"}
                </button>
            </form>
        </main>
    );
};

export default AuthScreen;
