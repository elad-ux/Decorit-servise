import { Link } from "react-router-dom";
import { useHomeArea } from "../lib/useHomeArea";

/** "↩ חזרה לתפריט" — hidden for a user whose whole access is one area, since for them there is no menu. */
export default function BackToHub() {
  const { loaded, singleArea } = useHomeArea();
  if (!loaded || singleArea) return null;
  return (
    <Link to="/" className="btn-link">
      ↩ חזרה לתפריט
    </Link>
  );
}
