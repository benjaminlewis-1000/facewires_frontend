import React from 'react';
import './App.css';
import {
  BrowserRouter as Router,
  Switch,
  Route,
  Redirect
} from "react-router-dom";
import MainApp from "./components/mainApp";
import ErrorBoundary from "./components/errorBoundary";
import { FRONTEND_URL, AUTHELIA_LOGIN_URL } from './config';

const RedirectToSSO = () => {
  const returnUrl = `${FRONTEND_URL}/`;
  window.location.href = `${AUTHELIA_LOGIN_URL}?next=${encodeURIComponent(returnUrl)}`;

  return <div style={{ padding: '20px', textAlign: 'center' }}>Redirecting to secure login...</div>;
};

const App = () => {
  return (
    // Last-resort catch for anything the per-panel boundaries don't cover
    // (AUDIT.md H4) - better a "reload" page than a blank white screen.
    <ErrorBoundary fullPage>
    <Router>
      <div className="app-routes">
        <main>
          <Switch>
            <Route exact path="/" component={MainApp} />
            <Route exact path="/login">
              <Redirect to="/" />
            </Route>
            <Route component={RedirectToSSO} />
          </Switch>
        </main>
      </div>
    </Router>
    </ErrorBoundary>
  );
};

export default App;