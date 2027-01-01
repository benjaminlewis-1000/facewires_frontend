import React from 'react';

// "Confirm row" / "Verify row" style buttons that commit everything up to
// their row in one click (gallery.jsx, rotationReviewTool.jsx).
//
// They must not keep keyboard focus after a mouse click (AUDIT.md L15):
// both grids key their rows by position, so after the commit re-renders,
// React reuses the same focused <button> for whatever row now sits there,
// and a later Enter/Space would silently commit a different batch (which
// then needs an undo to take back). Preventing the mousedown default
// stops the browser moving focus to the button; the click still fires, and
// keyboard users can still Tab to it deliberately.
export default function RowActionButton({ className, style, disabled, onClick, title, children }) {
  return (
    <button
      type='button'
      className={className}
      style={style}
      disabled={disabled}
      title={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
