import { Link } from "react-router-dom";

export function NotFound() {
  return (
    <div className="py-12 text-center sm:py-20">
      <p className="label-caps">Error 404</p>
      <h1 className="headline mt-4 text-7xl sm:text-9xl">
        Row Z,
        <br />
        <span className="text-tomato">seat 404</span>
      </h1>
      <p className="mx-auto mt-5 max-w-sm text-lg text-ink-soft">
        That seat does not exist. Maybe it never did.
      </p>
      <Link to="/" className="btn btn-primary mt-8">
        Back to the shows
      </Link>
    </div>
  );
}
