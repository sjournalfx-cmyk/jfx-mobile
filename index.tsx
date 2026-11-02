import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';

// Renders any boot/render crash on-screen instead of a blank screen, so
// device users can report the underlying error (no WebView console needed).
class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('App crashed:', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (error) {
      return (
        <div style={{ padding: 24, fontFamily: 'monospace', background: '#050505', color: '#fff', whiteSpace: 'pre-wrap' }}>
          <h1 style={{ fontSize: 18, marginBottom: 12 }}>Something went wrong</h1>
          <p style={{ color: '#FF4F01', marginBottom: 12 }}>{String(error.message || error)}</p>
          <p style={{ fontSize: 12, color: '#888' }}>{error.stack || ''}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
