import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PhoneCompanionStatus } from '@shared/contracts'
import { encodeQrMatrix } from '@shared/qrSvg'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'
import '../styles/market-tester.css'

interface PhoneCompanionModalProps {
  onClose: () => void
}

export function PhoneCompanionModal({
  onClose
}: PhoneCompanionModalProps): React.JSX.Element {
  const [status, setStatus] = useState<PhoneCompanionStatus | null>(null)
  const [selectedAddress, setSelectedAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    const res = await window.roblue.companion.getStatus()
    if (!res.ok) {
      setError(res.error)
      return
    }
    setStatus(res.value)
    setSelectedAddress((prev) =>
      prev && res.value.interfaces.some((iface) => iface.address === prev)
        ? prev
        : (res.value.bindAddress ?? res.value.interfaces[0]?.address ?? '127.0.0.1')
    )
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const pairingUrl = status?.pairingUrl ?? null
  const qrMatrix = useMemo(() => {
    if (!pairingUrl) return null
    try {
      return encodeQrMatrix(pairingUrl)
    } catch {
      return null
    }
  }, [pairingUrl])

  const handleEnable = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.roblue.companion.enable(selectedAddress || undefined)
      if (!res.ok) {
        setError(res.error)
        return
      }
      setStatus(res.value)
      setNotice('LAN Phone Companion enabled. Scan the QR code on the same Wi-Fi network.')
    } finally {
      setBusy(false)
    }
  }

  const handleDisable = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.roblue.companion.disable()
      if (!res.ok) {
        setError(res.error)
        return
      }
      setStatus(res.value)
      setNotice('LAN Phone Companion stopped and all clients disconnected.')
    } finally {
      setBusy(false)
    }
  }

  const handleRotate = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.roblue.companion.rotateToken()
      if (!res.ok) {
        setError(res.error)
        return
      }
      setStatus(res.value)
      setNotice('Rotated pairing token and disconnected existing clients.')
    } finally {
      setBusy(false)
    }
  }

  const handleCopyLink = async (): Promise<void> => {
    if (!status?.pairingUrl) return
    try {
      await navigator.clipboard.writeText(status.pairingUrl)
      setNotice('Copied pairing link to clipboard.')
    } catch {
      setError('Could not copy link.')
    }
  }

  return (
    <div
      className="market-backdrop"
      role="dialog"
      aria-label="LAN Phone Companion"
      data-testid="phone-companion-modal"
      onClick={onClose}
    >
      <div className="companion-modal" onClick={(e) => e.stopPropagation()}>
        <header className="market-modal__head">
          <div className="market-modal__title">
            <Icon name="plug" size={18} />
            <h2>LAN Phone Companion</h2>
            <StatusPill tone={status?.listening ? 'success' : 'neutral'}>
              {status?.listening
                ? `Listening · ${status.connectedClients} client(s)`
                : 'Off'}
            </StatusPill>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Close Phone Companion">
            <Icon name="close" size={15} />
          </button>
        </header>

        <div className="companion-body">
          <p className="store-privacy-note">
            Opt-in local Wi-Fi companion (disabled at startup, zero cloud relay). Phones can view
            live chat turns, send prompts, and approve/reject permissions or diffs — never
            Settings, API keys, files, or publishing.
          </p>

          {error ? (
            <div className="notice notice--danger" role="alert">
              <Icon name="alert" size={14} />
              <span>{error}</span>
            </div>
          ) : null}
          {status?.warning ? (
            <div className="notice notice--warning" role="status">
              <Icon name="info" size={14} />
              <span>{status.warning}</span>
            </div>
          ) : null}
          {notice ? (
            <div className="notice notice--info" role="status">
              <Icon name="info" size={14} />
              <span>{notice}</span>
            </div>
          ) : null}

          <div className="thumb-field">
            <label htmlFor="companion-iface">Private Network Interface</label>
            <select
              id="companion-iface"
              className="assets-select"
              value={selectedAddress}
              disabled={busy || Boolean(status?.listening)}
              onChange={(e) => setSelectedAddress(e.target.value)}
            >
              {(status?.interfaces ?? []).map((iface) => (
                <option key={iface.address} value={iface.address}>
                  {iface.name} ({iface.address})
                </option>
              ))}
            </select>
          </div>

          {status?.listening && qrMatrix ? (
            <div className="companion-qr-wrap">
              <svg
                className="companion-qr-svg"
                xmlns="http://www.w3.org/2000/svg"
                viewBox={`0 0 ${qrMatrix.size + 4} ${qrMatrix.size + 4}`}
                shapeRendering="crispEdges"
                role="img"
                aria-label="Phone pairing QR code"
              >
                {qrMatrix.modules.flatMap((row, r) =>
                  row.map((dark, c) =>
                    dark ? (
                      <rect
                        key={`${r}-${c}`}
                        x={c + 2}
                        y={r + 2}
                        width={1}
                        height={1}
                        fill="currentColor"
                      />
                    ) : null
                  )
                )}
              </svg>
              <code className="store-finding__snippet">{status.url}</code>
              <div className="assets-btn-row">
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => void handleCopyLink()}
                >
                  Copy Pairing Link
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={busy}
                  onClick={() => void handleRotate()}
                  data-testid="companion-rotate-btn"
                >
                  Rotate Token / Disconnect All
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <footer className="thumb-modal__foot">
          <span className="store-card__votes">
            QR rendered offline in SVG — no external servers contacted.
          </span>
          <div className="assets-btn-row">
            <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>
              Close
            </button>
            {status?.listening ? (
              <button
                type="button"
                className="btn btn--danger btn--sm"
                disabled={busy}
                onClick={() => void handleDisable()}
                data-testid="companion-disable-btn"
              >
                Turn Off
              </button>
            ) : (
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={busy}
                onClick={() => void handleEnable()}
                data-testid="companion-enable-btn"
              >
                Enable Companion
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  )
}
