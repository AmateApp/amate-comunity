import { InvalidEmailLink } from '@/components/auth-frame';
// Legacy reusable links are never valid in Community.
export default function ExpiredInvite() { return <InvalidEmailLink invitation />; }
