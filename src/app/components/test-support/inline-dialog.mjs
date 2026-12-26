// Radix normally portals content into document.body, which is absent in Node.
// Only alias the portal wrapper for SSR tests. Keep the real controls and context.
export * from "../ui/dialog.tsx";
export const DialogContent = ({ children }) => children;
