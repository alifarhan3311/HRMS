/**
 * Guards authenticated routes by validating the HttpOnly cookie session.
 * Redux user state improves rendering, but is never treated as proof that a
 * browser session is still valid.
 */
import { useEffect, useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import {
  clearCredentials,
  setCredentials,
} from '../../features/auth/store/auth.slice';
import { useGetMeQuery } from '../../features/auth/api/auth.api';

const SESSION_RETRY_DELAYS = [1000, 3000];

export default function ProtectedRoute({ children }) {
  const location = useLocation();
  const dispatch = useDispatch();
  const { data, error, isLoading, isFetching, isError, refetch } = useGetMeQuery(undefined, {
    refetchOnMountOrArgChange: 60,
  });

  const isAuthenticationError = error?.status === 401 || error?.status === 403;
  const serverMessage = error?.data?.error?.message;
  const isRateLimited = error?.status === 429;
  const isTransient = error?.status === 0 || (error?.status >= 500 && error?.status < 600);
  const retryCount = useRef(0);
  const hasVerifiedSession = Boolean(data?.data?.user);

  useEffect(() => {
    if (!isError && !isFetching) retryCount.current = 0;
    if (!isTransient || !isError || isFetching || retryCount.current >= SESSION_RETRY_DELAYS.length) return;
    const timer = setTimeout(() => {
      retryCount.current += 1;
      refetch();
    }, SESSION_RETRY_DELAYS[retryCount.current]);
    return () => clearTimeout(timer);
  }, [isTransient, isError, isFetching, refetch]);

  useEffect(() => {
    if (data?.data?.user) dispatch(setCredentials(data.data.user));
  }, [data, dispatch]);

  useEffect(() => {
    // A temporary API/database 5xx must not destroy a valid browser session.
    // Only an explicit authentication/authorization response sends the user
    // back to login.
    if (isAuthenticationError) dispatch(clearCredentials());
  }, [dispatch, isAuthenticationError]);

  if (isLoading || (isFetching && !data?.data?.user)) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-sm text-muted-foreground">Loading session...</p>
        </div>
      </div>
    );
  }

  if (isAuthenticationError) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (hasVerifiedSession && (!isError || isTransient)) {
    return (
      <>
        {children}
        {isError && <div className="fixed bottom-4 right-4 z-50 flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-3 rounded-xl border border-amber-500/40 bg-card p-3 text-sm shadow-lg">
          <span role="status">Connection interrupted. Some information may be out of date.</span>
          <button type="button" disabled={isFetching} onClick={() => refetch()}
            className="font-semibold text-primary underline disabled:opacity-50">
            {isFetching ? 'Reconnecting…' : 'Retry connection'}
          </button>
        </div>}
      </>
    );
  }

  if (isError) {
    return (
      <div className="flex h-screen items-center justify-center bg-background p-4">
        <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-foreground">Unable to load your session</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {isRateLimited
              ? 'Too many requests were received. Please wait briefly and try again.'
              : serverMessage || 'The server returned a temporary error. Your login session has not been cleared.'}
          </p>
          {Boolean(error?.status) && (
            <p className="mt-2 text-xs text-muted-foreground">Error status: {error.status}</p>
          )}
          <button
            type="button"
            onClick={refetch}
            className="mt-5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  return null;
}
