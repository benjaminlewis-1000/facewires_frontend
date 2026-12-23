import React from 'react';
import { Message } from 'semantic-ui-react';
import '../css/noticeStack.css';

// How many "Action failed" notices are kept at once - the oldest goes first.
export const MAX_ACTION_ERRORS = 4;

// Adds an action-failure notice. The same text again (say, a row of actions
// failing the same way) bumps a "(×N)" count on the existing notice instead
// of stacking duplicates. Exported for tests.
export function addActionError(list, message, id = `${Date.now()}-${Math.random().toString(36).slice(2)}`){
  const existing = list.find(notice => notice.content === message)
  if (existing) return list.map(notice => notice === existing ? { ...notice, count: notice.count + 1 } : notice)
  return [...list, { id, content: message, count: 1 }].slice(-MAX_ACTION_ERRORS)
}

// One fixed spot at the top right for every transient notice, stacked
// oldest-first (AUDIT.md Q4 - they each used to sit at the same
// top:90/right:20, so a second one hid the first). Each notice is
// {key, tone: 'success'|'error'|'warning', header?, content, count?, onDismiss}.
export default function NoticeStack({ notices }){
  if (!notices.length) return null
  return (
    <div className='noticeStack' role='status' aria-live='polite'>
      {notices.map(notice => (
        <Message
          key={notice.key}
          positive={notice.tone === 'success'}
          negative={notice.tone === 'error'}
          warning={notice.tone === 'warning'}
          header={notice.header}
          content={notice.count > 1 ? `${notice.content} (×${notice.count})` : notice.content}
          onDismiss={notice.onDismiss}
        />
      ))}
    </div>
  )
}
