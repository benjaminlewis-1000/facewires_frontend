import React from 'react';
import '../css/folderList.css'

// Controlled, like PersonSidebar: the selected folder lives in PicasaScreen
// (props.selectedId) and is matched by id, so it survives tab switches
// (AUDIT.md M1). On mount, if nothing valid is selected yet (a first visit
// to this tab, or the remembered folder is gone), it selects the first one.
// PureComponent for the same reason as PersonSidebar (AUDIT.md E2).
class FolderSidebar extends React.PureComponent{

  componentDidMount() {
    const folders = this.props.folders
    if (folders.length > 0 && !folders.some(f => f.id === this.props.selectedId)){
      this.props.setSource('folder', folders[0].url, folders[0].id, 0)
    }
  }

  handleClick(index, url, id) {
    this.props.setSource('folder', url, id, index)
  }

  makeFolder (value, index, selected) {
    var className = selected ? 'click-state' : 'base-state';
    return(
      <button
        className={className}
        key={`folder-${value.id}`}
        onClick = {() => this.handleClick(index, value.url, value.id) }
      >
        {value.top_level_name}  ({value.num_images})
      </button>
    );
  }

  render() {
    const folders = this.props.folders

    // An empty list used to crash here (folders[0].year) and blank the app
    // (AUDIT.md L7).
    if (folders.length === 0){
      return (
        <div className="sidebarList" id="folderSidebar">
          <p className='yearDivider'>No folders yet</p>
        </div>
      )
    }

    // Folders arrive sorted newest year first (PicasaScreen's
    // compareDirectories); a divider starts each new year. Keys are prefixed
    // so a year (e.g. 2014) can't collide with a folder's key (AUDIT.md L7).
    const items = []
    let currentFolderYear = null
    for (const [index, value] of folders.entries()) {
      if (value.year !== currentFolderYear){
        items.push(<p key={`year-${value.year}`} className='yearDivider'>{value.year}</p>)
        currentFolderYear = value.year
      }
      items.push(this.makeFolder(value, index, value.id === this.props.selectedId))
    }

    return(
      <div className="sidebarList" id="folderSidebar">
        {items}
      </div>
    );
  }

}

export default FolderSidebar
