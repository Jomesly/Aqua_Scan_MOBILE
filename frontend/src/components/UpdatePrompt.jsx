import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { Button, Notice } from './ui';
import { getAppUpdater } from '../lib/appUpdater';

const UpdateCtx = createContext(null);
const AUTO_CHECK_DELAY_MS = 3000;
let autoCheckedThisLaunch = false;

/**
 * App-wide update state for the signed-in shell: one silent check per launch, a
 * prompt when an update applies, and a manual check for Settings.
 */
export function UpdateProvider({ children }) {
  const updater = getAppUpdater();
  const [offer, setOffer] = useState(null); // { status: 'ota' | 'native', manifest }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const busyRef = useRef(false);

  const present = useCallback((result) => {
    if (result.status !== 'ota' && result.status !== 'native') return;
    // Never swap the offer underneath an installation that is already running.
    if (busyRef.current) return;
    setError(null);
    setOffer({ status: result.status, manifest: result.manifest });
  }, []);

  useEffect(() => {
    let mounted = true;
    // The flag is set inside the timer so StrictMode's mount/unmount/mount still runs one check.
    const timer = setTimeout(() => {
      if (autoCheckedThisLaunch) return;
      autoCheckedThisLaunch = true;
      updater.check({ manual: false }).then((result) => {
        if (mounted) present(result);
        else autoCheckedThisLaunch = false; // signed out mid-check: try again on the next sign-in
      });
    }, AUTO_CHECK_DELAY_MS);
    return () => { mounted = false; clearTimeout(timer); };
  }, [updater, present]);

  const checkNow = useCallback(async () => {
    const result = await updater.check({ manual: true });
    present(result);
    return result;
  }, [updater, present]);

  const later = () => {
    if (busy) return;
    updater.dismiss(offer.manifest.version);
    setOffer(null);
  };

  const updateNow = async () => {
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await updater.applyOta(offer.manifest); // the plugin reloads the app on success
    } catch (e) {
      setError(e?.message || 'The update could not be installed. Try again later.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const downloadApk = () => {
    try {
      updater.openApkDownload(offer.manifest);
      setOffer(null);
    } catch (e) {
      setError(e?.message || 'The download could not be opened.');
    }
  };

  const value = useMemo(() => ({ checkNow, installedInfo: updater.installedInfo }), [checkNow, updater]);

  return (
    <UpdateCtx.Provider value={value}>
      {children}
      {offer && (
        <UpdateDialog offer={offer} busy={busy} error={error} onLater={later} onUpdate={updateNow} onDownload={downloadApk} />
      )}
    </UpdateCtx.Provider>
  );
}

export const useAppUpdates = () => useContext(UpdateCtx);

function UpdateDialog({ offer, busy, error, onLater, onUpdate, onDownload }) {
  const ref = useRef(null);
  const { version, notes } = offer.manifest;
  const native = offer.status === 'native';

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    dialog?.querySelector('.btn.primary')?.focus();
  }, []);

  // Close the native dialog before React removes it, so focus returns to the element that opened it.
  const closeThen = (fn) => () => {
    if (busy) return;
    if (ref.current?.open) ref.current.close();
    fn();
  };

  return (
    <dialog
      ref={ref}
      className="update-dialog"
      aria-labelledby="update-title"
      aria-describedby="update-body"
      onCancel={(e) => { e.preventDefault(); closeThen(onLater)(); }}
    >
      <h2 id="update-title">{native ? 'New app version required' : 'Update available'} (v{version})</h2>
      <p id="update-body" className="subtle">
        {native
          ? 'This update needs a new version of the app. Download and install it from GitHub; your ponds, rounds and photos stay on this phone.'
          : 'Downloads the new version and restarts the app. Your ponds, rounds and photos stay on this phone.'}
      </p>
      {notes && <p className="update-notes">{notes}</p>}
      {error && <Notice kind="error" role="alert">{error}</Notice>}
      <div className="update-actions">
        <button type="button" className="btn ghost" onClick={closeThen(onLater)} disabled={busy}>Later</button>
        {native ? (
          <Button type="button" className="primary" icon={Download} onClick={closeThen(onDownload)}>Download update</Button>
        ) : (
          <Button type="button" className="primary" icon={RefreshCw} busy={busy} onClick={onUpdate}>
            {busy ? 'Updating…' : 'Update now'}
          </Button>
        )}
      </div>
    </dialog>
  );
}
