// Catches errors thrown while rendering its children: here, mainly a failed download of the
// lazily loaded map chunk. Without a boundary, a render error unmounts the whole app.
// Error boundaries are still class components: React has no hook for them yet.
// (Angular's nearest equivalent is a custom ErrorHandler, though that one is app-wide.)
import { Component, type ErrorInfo, type ReactNode } from 'react';

type MapErrorBoundaryProps = { children: ReactNode };
type MapErrorBoundaryState = { failed: boolean };

export class MapErrorBoundary extends Component<MapErrorBoundaryProps, MapErrorBoundaryState> {
  state: MapErrorBoundaryState = { failed: false };

  /** Called during render after a child throws: switch to the fallback UI. */
  static getDerivedStateFromError(): MapErrorBoundaryState {
    return { failed: true };
  }

  /** Called after the fallback is shown: the place to log or report the error. */
  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('The map failed to load:', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex h-full items-center justify-center bg-slate-100 p-4">
        <p role="alert" className="max-w-sm rounded-md bg-red-50 px-4 py-2 text-sm text-red-800 shadow">
          The map could not load. Check your connection and{' '}
          <button type="button" onClick={() => window.location.reload()} className="font-semibold underline">
            reload the page
          </button>
          .
        </p>
      </div>
    );
  }
}
