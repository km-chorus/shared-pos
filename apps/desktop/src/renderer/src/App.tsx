import { RouterProvider } from 'react-router-dom';
import { router } from './app/router.js';
import { AuthGate } from './auth/AuthGate.js';
import { AuthProvider } from './auth/AuthProvider.js';

export default function App() {
  return (
    <AuthProvider>
      <AuthGate>
        <RouterProvider router={router} />
      </AuthGate>
    </AuthProvider>
  );
}
