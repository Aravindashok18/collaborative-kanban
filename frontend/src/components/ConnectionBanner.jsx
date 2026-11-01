import { useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import Icon from './Icon.jsx';

/** Tells the user when live updates are paused, and confirms when the board was resynced. */
export default function ConnectionBanner() {
  const { connection, syncEpoch } = useWorkspace();
  const [recovered, setRecovered] = useState(false);
  const wasDown = useRef(false);
  const epoch = useRef(syncEpoch);

  useEffect(() => {
    if (connection === 'reconnecting' || connection === 'offline') wasDown.current = true;
  }, [connection]);

  useEffect(() => {
    if (syncEpoch !== epoch.current && wasDown.current) {
      epoch.current = syncEpoch;
      wasDown.current = false;
      setRecovered(true);
      const t = setTimeout(() => setRecovered(false), 3500);
      return () => clearTimeout(t);
    }
    epoch.current = syncEpoch;
    return undefined;
  }, [syncEpoch]);

  if (connection === 'reconnecting' || connection === 'offline') {
    return (
      <div className="banner banner-warn" role="status">
        <Icon name="wifioff" /> Connection lost. Reconnecting… your board will refresh automatically.
      </div>
    );
  }
  if (recovered) {
    return (
      <div className="banner banner-ok" role="status">
        <Icon name="check" /> Back online. The board was refreshed with the latest changes.
      </div>
    );
  }
  return null;
}
