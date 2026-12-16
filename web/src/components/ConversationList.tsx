import type { Conversation } from '../api/types'
import { Avatar } from './Avatar'
import { avatarColor, conversationLabel, initials } from './avatar'
import styles from './ConversationList.module.css'

export function ConversationList({
  conversations, selectedId, onSelect, onDelete,
}: {
  conversations: Conversation[]
  selectedId: string | null
  onSelect: (id: string) => void
  onDelete?: (c: Conversation) => void
}): React.JSX.Element {
  return (
    <ul className={styles.list}>
      {conversations.map((c) => (
        <li key={c.id} className={styles.item}>
          <button
            className={`${styles.row} ${c.id === selectedId ? styles.active : ''}`}
            onClick={() => onSelect(c.id)}
          >
            <Avatar src={c.avatarPath} className={styles.avatar} style={{ background: avatarColor(c.id) }}>
              {c.type === 'group' ? '👥' : initials(c.displayName)}
            </Avatar>
            <span className={styles.name}>{conversationLabel(c)}</span>
            {c.unreadCount > 0 ? (
              <span className={styles.badge} aria-label={`${c.unreadCount} unread`}>
                {c.unreadCount > 99 ? '99+' : c.unreadCount}
              </span>
            ) : null}
          </button>
          {onDelete ? (
            <button
              className={styles.deleteBtn}
              aria-label={`Delete conversation with ${conversationLabel(c)}`}
              title="Delete conversation"
              onClick={() => onDelete(c)}
            >
              🗑
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
