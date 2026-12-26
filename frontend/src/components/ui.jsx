const styles = {
    primary: "bg-blue-600 hover:bg-blue-500",
    plain: "bg-gray-700 hover:bg-gray-600",
    danger: "bg-red-700 hover:bg-red-600",
};

export const Button = ({ look = "plain", className = "", ...props }) => (
    <button
        type="button"
        className={`px-3 py-1.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11 rounded text-sm font-semibold transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed ${styles[look]} ${className}`}
        {...props}
    />
);

export const Field = ({ label, hint, ...props }) => (
    <label className="block text-sm text-gray-300">
        {label}
        <input
            className="mt-1 w-full rounded bg-gray-800 border border-gray-600 px-3 py-2 text-gray-100 focus:outline-none focus:border-blue-400"
            {...props}
        />
        {hint && <span className="block mt-1 text-xs text-gray-400">{hint}</span>}
    </label>
);

export const ErrorText = ({ children }) =>
    children ? (
        <p role="alert" className="text-sm text-red-400 break-words">
            {children}
        </p>
    ) : null;

export function formatBytes(bytes) {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let i = 0;
    while (bytes >= 1024 && i < units.length - 1) {
        bytes /= 1024;
        i++;
    }
    return `${i ? bytes.toFixed(1) : bytes} ${units[i]}`;
}
