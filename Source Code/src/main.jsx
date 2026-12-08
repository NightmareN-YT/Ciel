import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import { applySavedTheme } from './theme.js';

applySavedTheme(); // before the first paint, so a light or custom theme doesn't flash dark

createRoot(document.getElementById('root')).render(<App />);
