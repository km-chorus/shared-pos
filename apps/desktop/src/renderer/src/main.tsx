import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.js';
import { EDITION, edition } from './edition/edition.js';
import './app.css';

// The edition's brand (colours) and window title apply before the first render.
document.documentElement.dataset.edition = EDITION;
document.title = `${edition.appName} | ${edition.editionLabel}`;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);