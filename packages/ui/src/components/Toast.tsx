import { useEffect } from "react";

export function Toast({
  message,
  onDone,
  ms = 2200,
}: {
  message: string | null;
  onDone: () => void;
  ms?: number;
}) {
  useEffect(() => {
    if (!message) return;
    const t = window.setTimeout(onDone, ms);
    return () => window.clearTimeout(t);
  }, [message, onDone, ms]);

  if (!message) return null;
  return (
    <div className="chief-toast" role="status" aria-live="polite">
      {message}
    </div>
  );
}
