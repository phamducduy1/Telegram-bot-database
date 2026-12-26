// Phones and tablets: touch is the main input and memory is scarce.
export const isPhone = matchMedia("(hover: none) and (pointer: coarse)").matches;

let lock;
let wanted = false;

// A phone that locks its screen freezes the page, which stops transfers.
export async function keepAwake(on) {
    wanted = on;
    if (!isPhone || !navigator.wakeLock) return;
    if (!on) {
        lock?.then((l) => l?.release());
        lock = undefined;
    } else if (!lock && document.visibilityState === "visible") {
        // Refused in low-power mode; transfers still work, just not locked.
        lock = navigator.wakeLock.request("screen").catch(() => null);
    }
}

// Browsers drop the lock whenever the page is hidden.
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") lock = undefined;
    else if (wanted) keepAwake(true);
});
