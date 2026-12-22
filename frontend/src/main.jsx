import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom';
import '@fontsource-variable/geist-mono';
import './styles.css';
import './landing-type.css';
import './app-ios.css';
import Shell from './components/Shell';
import { ToastProvider } from './components/ui';
import { ConfirmProvider, MotionProvider } from './components/Motion';
import { AuthProvider } from './lib/auth';
import { initAndroidBackButton } from './lib/mobile';
import { notifyAppReady } from './lib/appUpdater';
import Login from './pages/Login';
import Landing from './pages/Landing';
import Dashboard from './pages/Dashboard';
import Ponds from './pages/Ponds';
import Pond from './pages/Pond';
import NewRound from './pages/NewRound';
import Round from './pages/Round';
import Evaluation from './pages/Evaluation';
import Maintenance from './pages/Maintenance';
import ContentPage from './pages/ContentPage';
import Profile from './pages/Profile';
import NotFound from './pages/NotFound';

const router = createBrowserRouter([
  { path: '/welcome', element: <Landing /> },
  { path: '/login', element: <Login /> },
  {
    path: '/',
    element: <Shell />,
    children: [
      { index: true, element: <Dashboard /> },
      { path: 'ponds', element: <Ponds /> },
      { path: 'ponds/:pondId', element: <Pond /> },
      { path: 'sample', element: <NewRound /> },
      { path: 'rounds/:roundId', element: <Round /> },
      { path: 'review', element: <Navigate to="/" replace /> },
      { path: 'evaluation', element: <Evaluation /> },
      { path: 'settings', element: <Maintenance /> },
      { path: 'maintenance', element: <Navigate to="/settings" replace /> },
      { path: 'faqs', element: <ContentPage contentKey="faqs" /> },
      { path: 'about', element: <ContentPage contentKey="about" /> },
      { path: 'profile', element: <Profile /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

initAndroidBackButton(router);

// Confirms this web bundle booted, after React's first commit (so a bundle whose first render
// crashes is never acknowledged); otherwise the OTA updater rolls back to the last good one.
function AppReady() {
  useEffect(() => { notifyAppReady(); }, []);
  return null;
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <MotionProvider>
      <AuthProvider>
        <ToastProvider>
          <ConfirmProvider>
            <RouterProvider router={router} />
            <AppReady />
          </ConfirmProvider>
        </ToastProvider>
      </AuthProvider>
    </MotionProvider>
  </React.StrictMode>,
);
