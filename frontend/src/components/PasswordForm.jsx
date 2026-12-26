import { useState } from "react";
import { changePassword } from "../lib/session";
import { Button, ErrorText, Field } from "./ui";

const PasswordForm = ({ username, onClose }) => {
    const [values, setValues] = useState({ current: "", next: "", repeat: "" });
    const [state, setState] = useState({});
    const field = (name) => ({
        type: "password",
        required: true,
        value: values[name],
        onChange: (e) => setValues((v) => ({ ...v, [name]: e.target.value })),
    });

    const submit = async (e) => {
        e.preventDefault();
        if (values.next.length < 10) return setState({ error: "Use at least 10 characters." });
        if (values.next !== values.repeat) return setState({ error: "The passwords don't match." });
        setState({ busy: true });
        try {
            await changePassword(username, values.current, values.next);
            setState({ done: true });
        } catch (err) {
            setState({ error: err.message });
        }
    };

    if (state.done) {
        return (
            <div className="bg-gray-800 rounded-xl p-4 flex items-center justify-between gap-4">
                <p className="text-sm">Password changed. Your other devices were logged out.</p>
                <Button onClick={onClose}>Close</Button>
            </div>
        );
    }
    return (
        <form onSubmit={submit} className="bg-gray-800 rounded-xl p-4 space-y-3 max-w-sm">
            <h2 className="font-bold">Change password</h2>
            <Field label="Current password" autoComplete="current-password" {...field("current")} />
            <Field label="New password" autoComplete="new-password" {...field("next")} />
            <Field label="Repeat new password" autoComplete="new-password" {...field("repeat")} />
            <ErrorText>{state.error}</ErrorText>
            <div className="flex gap-2">
                <Button type="submit" look="primary" disabled={state.busy}>
                    {state.busy ? "Please wait…" : "Change password"}
                </Button>
                <Button onClick={onClose}>Cancel</Button>
            </div>
        </form>
    );
};

export default PasswordForm;
