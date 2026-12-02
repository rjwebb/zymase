/** An error message with a button that dismisses it. */
export function ErrorNote({ message, onDismiss }) {
  if (!message) return null;
  return (
    <p className="error note" role="alert">
      <span>{message}</span>
      {onDismiss && (
        <button type="button" className="dismiss" aria-label="Dismiss" onClick={onDismiss}>
          ×
        </button>
      )}
    </p>
  );
}
