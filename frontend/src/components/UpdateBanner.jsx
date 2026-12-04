export default function UpdateBanner({
  updateInfo,
  statusMessage,
  busy,
  videoActive,
  onApply,
  onDismiss,
}) {
  if (!updateInfo?.updateAvailable && !statusMessage) return null;

  const isUpdateReady = Boolean(updateInfo?.updateAvailable);
  const label = isUpdateReady ? updateInfo.message : statusMessage;

  return (
    <div className="pv-update-banner mac-glass" role="status" aria-live="polite">
      <div className="pv-update-copy">
        <span className={`pv-update-dot ${isUpdateReady ? 'ready' : ''}`} aria-hidden="true" />
        <span>
          {label}
          {isUpdateReady && videoActive ? ' (paused safely while playing)' : ''}
        </span>
      </div>

      <div className="pv-update-actions">
        {isUpdateReady && (
          <button
            type="button"
            className="pv-update-apply-btn"
            disabled={busy || videoActive}
            onClick={onApply}
          >
            {busy ? 'Applying...' : updateInfo.actionLabel || 'Update'}
          </button>
        )}
        <button
          type="button"
          className="pv-update-dismiss-btn"
          onClick={onDismiss}
          aria-label="Dismiss update notification"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
