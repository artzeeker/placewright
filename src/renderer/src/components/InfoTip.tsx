import { Icon } from './Icon'

interface InfoTipProps {
  text: string
  label?: string
  align?: 'left' | 'right' | 'center'
}

export function InfoTip({
  text,
  label = 'More info',
  align = 'center'
}: InfoTipProps): React.JSX.Element {
  return (
    <span className="info-tip">
      <button
        type="button"
        className="info-tip__btn"
        aria-label={label}
        title={text}
      >
        <Icon name="info" size={13} />
      </button>
      <span
        role="tooltip"
        className={`info-tip__bubble info-tip__bubble--${align}`}
      >
        {text}
      </span>
    </span>
  )
}
