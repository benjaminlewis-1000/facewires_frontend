import React from 'react';
import store from 'store';
import GeocodeReviewTool from './geocodeReviewTool';
import UploadTool from './uploadTool';
import GooglePhotosTool from './googlePhotosTool';
import CameraGpsBackfillTool from './cameraGpsBackfillTool';
import ServerStatsTool from './serverStatsTool';
import VideoFaceExtractionTool from './videoFaceExtractionTool';
import ClassificationSettingsTool from './classificationSettingsTool';
import RotationReviewTool from './rotationReviewTool';
import MediaTimelineTool from './mediaTimelineTool';
import ErrorBoundary from './errorBoundary';

export const REAL_TOOLS = [
  { id: 'upload', name: 'Upload Photos' },
  { id: 'google-photos', name: 'Google Photos' },
  { id: 'geocode-review', name: 'Fix Geocoding' },
  { id: 'camera-gps-backfill', name: 'Camera GPS Backfill' },
  { id: 'server-stats', name: 'Server Stats' },
  { id: 'video-face-extraction', name: 'Video Face Extraction' },
  { id: 'classification-settings', name: 'Classification Settings' },
  { id: 'rotation-review', name: 'Rotation Review' },
  { id: 'media-timeline', name: 'Media Timeline' },
];

// Ideas for tools that don't exist yet, listed below the divider grayed out
// with what they'd do as the hover text (AUDIT.md Q2 - these used to open
// mock screens with fake controls).
export const PLANNED_TOOLS = [
  { id: 'duplicate-finder', name: 'Duplicate Finder', blurb: 'Scan the library for likely duplicate photos and review them side by side before deciding what to keep.' },
  { id: 'batch-rename', name: 'Batch Rename', blurb: 'Rename a folder of photos in bulk using a naming pattern, instead of one at a time.' },
  { id: 'export-report', name: 'Export Report', blurb: 'Generate a summary report of people, face counts, and review progress for a given date range.' },
];

// The last tool opened, remembered across reloads (AUDIT.md Q3 - Tools always
// reopened on Upload Photos). Google Photos is never restored: it starts
// locked on every load (see googlePhotosUnlocked), and reopening straight
// into it would skip that.
export const LAST_TOOL_KEY = 'tools_last_tool';

export function rememberedToolId() {
  const id = store.get(LAST_TOOL_KEY);
  return id !== 'google-photos' && REAL_TOOLS.some(t => t.id === id) ? id : REAL_TOOLS[0].id;
}

class ToolsScreen extends React.Component {

  constructor(props) {
    super(props);
    this.state = {
      selectedToolId: rememberedToolId(),
      // Google Photos sync soft-disabled per the user's own call
      // (2026-09-11) - it works fine for a user's own library/fully-added
      // albums, but a "joined, not saved" shared album isn't reliably
      // searchable in Google's own picker UI (a Google-side indexing gap,
      // not fixable here - see CLAUDE.md), which was the specific use
      // case that prompted this. Rather than remove the feature (it's
      // still genuinely useful for the cases that DO work), it's grayed
      // out in the sidebar and a double-click unlocks it for the rest of
      // this session - a deliberate small speed bump so it isn't
      // presented as a seamless, fully-solved feature, without hiding it
      // entirely. Not persisted (store/localStorage) - deliberately
      // resets on every reload, same reasoning as not persisting it
      // "permanently unlocked" would undercut the whole point of the bump.
      googlePhotosUnlocked: false,
    }
  }

  selectTool(id, extraState = {}) {
    this.setState({ selectedToolId: id, ...extraState })
    store.set(LAST_TOOL_KEY, id)
  }

  render() {
    const selectedTool = REAL_TOOLS.find(t => t.id === this.state.selectedToolId) || REAL_TOOLS[0]

    return (
      <div>
        <div className="sidebarList" id="toolSidebar">
          {REAL_TOOLS.map(tool => {
            const isSoftDisabled = tool.id === 'google-photos' && !this.state.googlePhotosUnlocked
            if (isSoftDisabled) {
              return (
                <button
                  key={tool.id}
                  className="sidebarToolDisabled"
                  title="Known limitation with shared albums not in your library - double-click to use anyway"
                  onDoubleClick={() => this.selectTool(tool.id, { googlePhotosUnlocked: true })}
                >
                  {tool.name}
                </button>
              )
            }
            return (
              <button
                key={tool.id}
                className={this.state.selectedToolId === tool.id ? 'click-state' : 'base-state'}
                onClick={() => this.selectTool(tool.id)}
              >
                {tool.name}
              </button>
            )
          })}
          <div className='geocodeSidebarDivider' />
          <div className='sidebarSectionLabel'>Not built yet</div>
          {PLANNED_TOOLS.map(tool => (
            <button
              key={tool.id}
              className='sidebarToolDisabled sidebarToolPlanned'
              aria-disabled='true'
              title={`${tool.blurb} (Not built yet.)`}
            >
              {tool.name}
            </button>
          ))}
        </div>

        <div className='screenHeader'>
          <span className='header_person_name'>{selectedTool.name}</span>
        </div>

        <div className='imageScreen'>
          <ErrorBoundary label={selectedTool.name} key={this.state.selectedToolId}>
          {this.state.selectedToolId === 'geocode-review' ? (
            <GeocodeReviewTool />
          ) : this.state.selectedToolId === 'camera-gps-backfill' ? (
            <CameraGpsBackfillTool />
          ) : this.state.selectedToolId === 'video-face-extraction' ? (
            <VideoFaceExtractionTool />
          ) : this.state.selectedToolId === 'classification-settings' ? (
            <ClassificationSettingsTool />
          ) : this.state.selectedToolId === 'rotation-review' ? (
            <RotationReviewTool ref={this.props.rotationReviewRef} onRecordUndo={this.props.onRecordUndo} />
          ) : this.state.selectedToolId === 'media-timeline' ? (
            <MediaTimelineTool />
          ) : this.state.selectedToolId === 'server-stats' ? (
            <ServerStatsTool
              stats={this.props.serverStats}
              loading={this.props.serverStatsLoading}
              loadError={this.props.serverStatsError}
              onRetry={this.props.onRetryServerStats}
              onRefresh={this.props.onRefreshServerStats}
            />
          ) : this.state.selectedToolId === 'upload' ? (
            <UploadTool
              uploads={this.props.uploads}
              onStartUpload={this.props.onStartUpload}
              onRetryUpload={this.props.onRetryUpload}
              onDismissUpload={this.props.onDismissUpload}
              onDismissAllUploads={this.props.onDismissAllUploads}
              onRemoveQueuedUpload={this.props.onRemoveQueuedUpload}
            />
          ) : this.state.selectedToolId === 'google-photos' ? (
            <GooglePhotosTool
              watches={this.props.photoWatches}
              syncSessions={this.props.photoSyncSessions}
              onFetchWatches={this.props.onFetchPhotoWatches}
              onAddWatch={this.props.onAddWatchedAlbum}
              onRemoveWatch={this.props.onRemoveWatchedAlbum}
              onStartSync={this.props.onStartPhotoSync}
              onDismissSync={this.props.onDismissPhotoSync}
            />
          ) : null}
          </ErrorBoundary>
        </div>
      </div>
    );
  }
}

export default ToolsScreen
