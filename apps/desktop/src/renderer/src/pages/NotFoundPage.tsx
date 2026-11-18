import { Link } from 'react-router-dom';
import { edition } from '../edition/edition.js';

export function NotFoundPage() {
  return (
    <section className="not-found">
      <strong>404</strong>
      <h1>Page not found</h1>
      <p>This page is not part of the {edition.editionLabel} workspace.</p>
      <Link to="/dashboard">Return to Dashboard</Link>
    </section>
  );
}