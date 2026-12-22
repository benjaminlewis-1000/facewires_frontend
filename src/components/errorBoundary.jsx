import React from 'react';
import '../css/errorBoundary.css';

// Catches a render-time crash in one panel so it can't take down the whole
// app (AUDIT.md H4). Without any boundary, React unmounts the entire tree
// on an uncaught render error - a white screen that also throws away
// PicasaScreen's undo history and any in-flight uploads.
//
// Wrapped around each independently-recoverable piece (the gallery, the
// sidebars, each Tools tool, the menu bar's bell), plus one last-resort
// boundary around the whole app in App.jsx (`fullPage`). "Reload this
// panel" just clears the error so the children remount; give the boundary a
// `key` that changes with its context (e.g. the selected tool) so moving on
// also resets it.
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error(`[ErrorBoundary] ${this.props.label || 'panel'} crashed`, error, info && info.componentStack);
  }

  reset() {
    this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;

    const label = this.props.label || 'This panel';
    const message = (this.state.error && this.state.error.message) || String(this.state.error);

    if (this.props.fullPage) {
      return (
        <div className='errorBoundary errorBoundaryFullPage' role='alert'>
          <p className='errorBoundaryTitle'>Something went wrong.</p>
          <p className='errorBoundaryMessage'>{message}</p>
          <button onClick={() => window.location.reload()}>Reload the page</button>
        </div>
      );
    }

    return (
      <div className={'errorBoundary' + (this.props.compact ? ' errorBoundaryCompact' : '')} role='alert'>
        <p className='errorBoundaryTitle'>{label} hit an error.</p>
        {!this.props.compact && (
          <p className='errorBoundaryNote'>The rest of the app, your undo history and any uploads are unaffected.</p>
        )}
        <p className='errorBoundaryMessage'>{message}</p>
        <button onClick={this.reset}>Reload this panel</button>
      </div>
    );
  }
}

export default ErrorBoundary;
