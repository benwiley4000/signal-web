import { useState, type CSSProperties, type ReactNode } from 'react'
import styles from './Avatar.module.css'

export function Avatar({
  src, className, style, children,
}: {
  src?: string | null
  className: string
  style?: CSSProperties
  children: ReactNode
}): React.JSX.Element {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showImage = Boolean(src && src !== failedSrc)

  return (
    <span className={className} style={style} aria-hidden="true">
      {showImage ? (
        <img
          className={styles.image}
          src={src ?? undefined}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(src ?? null)}
        />
      ) : children}
    </span>
  )
}
