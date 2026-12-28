import React, { Component } from 'react'
import { Menu } from 'semantic-ui-react'
import ApplicationErrorBell from './applicationErrorBell'
import ErrorBoundary from './errorBoundary'

export default class MenuExampleTabular extends Component {
  
  constructor(props) {
    super(props);

    this.state = {
      activeItem: 'People'
    }
  }
      // 

  handleItemClick = (e, { name }) => {
    this.setState({ activeItem: name })
    // this.props.setState(activeItem: name)
    this.props.tabSelectCallback(name)
  }

  handleSwitchClick = (identifier) => {
    this.props.setToggle(identifier)
  }

  createTabToggle(text, identifier, activeClass){
    if ( this.state.activeItem === activeClass){
      var classSpecific='menu_visible'
    }else{
      classSpecific='menu_hidden'
    }

    return(
      <span >
      <label className={`switch ${classSpecific}`} >
        <input
          type="checkbox"
          checked={!!this.props.toggleState[identifier]}
          onChange={() => this.handleSwitchClick(identifier)}
        ></input>
        <span className={`slider round ${classSpecific}`}></span>
      </label>
      <span className={`switchLabel ${classSpecific}`} >{text}</span>
      </span>
    )

  }

  render() {
    const { activeItem } = this.state

    const peopleState = activeItem === 'People' ? 'menu_visible' : 'menu_hidden'

    return (
    <div className = 'menu'>
      <Menu tabular id='menuBar'>
      
        <Menu.Item
          className="menuTab"
          name='Tools'
          active={activeItem === 'Tools'}
          onClick={this.handleItemClick}
        />
        <Menu.Item
          className="menuTab"
          name='Folders'
          active={activeItem === 'Folders'}
          onClick={this.handleItemClick}
        />
        <Menu.Item
          className="menuTab"
          name='People'
          active={activeItem === 'People'}
          onClick={this.handleItemClick}
        />

        <div id='menuRemnant'>

        <div id='UnlabelRemnant' className={`contextMenu ${peopleState}`}>
          {this.createTabToggle('Only Unlabeled Faces', 'unlabeled_toggle', 'People')}
        </div>

        <div id='PeopleRemnant' className={`contextMenu ${peopleState}`}>
          {this.createTabToggle('Only Unverified Faces', 'only_unverified_toggle', 'People')}
        </div>

        {/* Always visible regardless of tab, same as UndoRedoRemnant right
            below - an upload (Tools tab's "Upload Photos") keeps running
            in the background if you switch to People/Folders, so this is
            the only way to notice it's still going without switching back. */}
        {this.props.uploadingCount > 0 && (
          <div id='UploadRemnant' className='contextMenu'>
            <span className='uploadingIndicator'>{`Uploading ${this.props.uploadingCount}…`}</span>
          </div>
        )}

        <div id='UndoRedoRemnant' className='contextMenu'>
          <button
            className='undoRedoButton'
            disabled={!this.props.canUndo}
            title={this.props.undoLabel ? `Undo: ${this.props.undoLabel}` : 'Undo'}
            onClick={this.props.onUndo}
          >
            &#8630; Undo
          </button>
          <button
            className='undoRedoButton'
            disabled={!this.props.canRedo}
            title={this.props.redoLabel ? `Redo: ${this.props.redoLabel}` : 'Redo'}
            onClick={this.props.onRedo}
          >
            &#8631; Redo
          </button>
        </div>

        <div id='ApplicationErrorRemnant' className='contextMenu'>
          <ErrorBoundary label='Notifications' compact>
          <ApplicationErrorBell
            errors={this.props.applicationErrors || []}
            onDismiss={this.props.onDismissApplicationError}
            onRemovalDone={this.props.onRemovalDone}
          />
          </ErrorBoundary>
        </div>

        <div id='LogoutRemnant' className='contextMenu'>
          <button className='logoutIconButton' onClick={this.props.onLogout} title='Log out'>
            <img src='/logout-icon.png' alt='Log out' />
          </button>
        </div>

        </div>
        
      </Menu>
    </div>
    )
  }
}