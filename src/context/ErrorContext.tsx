/**
 * Error Context for displaying error modals anywhere in the app
 */

import React, {createContext, useContext, useState, useCallback} from 'react';
import {
  createAppError,
  type AppError,
} from '../constants/errorCodes';
import {
  registerErrorHandler,
  presentErrorWhenClear,
  beginErrorDismissal,
} from '../utils/errorBridge';

interface ErrorContextValue {
  /** Current error to display */
  error: AppError | null;
  /**
   * Show an error modal by error code.
   *
   * `string`, not `ErrorCode`: the OpenStoa mini-app is a separate package that
   * reaches this through `HostApi.showError(code: string, …)`, so the compiler
   * cannot guarantee the code is registered. `createAppError` gives an
   * unregistered one a real title and description rather than an empty modal.
   */
  showError: (code: string, details?: string) => void;
  /** Dismiss the error modal */
  clearError: () => void;
}

const ErrorContext = createContext<ErrorContextValue | null>(null);

export const ErrorProvider: React.FC<{children: React.ReactNode}> = ({
  children,
}) => {
  const [error, setError] = useState<AppError | null>(null);

  // The bridge, not this state, is what other code asks "is an error up?":
  // it answers synchronously, before React has rendered anything.
  const showError = useCallback((code: string, details?: string) => {
    console.log(`[ErrorModal] ${code}: ${details || ''}`);
    const appError = createAppError(code, details);
    presentErrorWhenClear(() => setError(appError));
  }, []);

  /**
   * The person dismissed the error. The sheet is still on screen until
   * ErrorModal reports it gone (`finishErrorDismissal`): its `onDismiss` on
   * iOS, the render that hides it elsewhere.
   */
  const clearError = useCallback(() => {
    setError(null);
    beginErrorDismissal();
  }, []);

  // Register handler so showGlobalError() works outside the React tree
  React.useEffect(() => {
    registerErrorHandler(showError);
  }, [showError]);

  return (
    <ErrorContext.Provider value={{error, showError, clearError}}>
      {children}
    </ErrorContext.Provider>
  );
};

export const useError = () => {
  const context = useContext(ErrorContext);
  if (!context) {
    throw new Error('useError must be used within ErrorProvider');
  }
  return context;
};

export default ErrorContext;
