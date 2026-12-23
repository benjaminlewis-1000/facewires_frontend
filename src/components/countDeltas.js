// Sidebar count bookkeeping shared by the components that apply a face
// action locally (gallery.jsx, mutableSelect.jsx) and the one that owns the
// counts (picasaScreen.jsx). Lives in its own module so mutableSelect.jsx
// can roll back a failed action without importing picasaScreen.jsx, which
// imports it (indirectly) in turn.

// Every per-person count field a delta can carry.
export const DELTA_FIELDS = [
  'num_faces', 'num_possibilities', 'num_possibilities_video', 'num_possibilities_image',
  'num_unverified_faces',
  'num_review_flagged', 'num_review_flagged_video', 'num_review_flagged_image',
  'num_review_flagged_unverified', 'num_review_flagged_no_proposal',
  'num_ignore_review', 'num_ignore_review_video', 'num_ignore_review_image',
];

// Undo (and rolling back a failed action) applies the exact inverse of the
// deltas an action originally applied; redo re-applies them as-is. Keeping
// this a pure negation, rather than recomputing from current state, is what
// lets it work whether or not the component that fired the action is still
// mounted. Covers every field (it used to cover only the first five, so the
// "Flagged for review" and "ignore review" counts never came back on undo).
export function negateDeltas(deltas){
  return deltas.map(delta => {
    const negated = { id: delta.id }
    for (const field of DELTA_FIELDS){
      if (delta[field]) negated[field] = -delta[field]
    }
    return negated
  })
}
