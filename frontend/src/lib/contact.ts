/**
 * Where "contact us" goes: an email to whoever runs this copy.
 *
 * VITE_CONTACT_URL, set when the site is built, replaces it with a web page or
 * another mailto: address.
 */
const configured = import.meta.env?.VITE_CONTACT_URL as string | undefined;

export const CONTACT_URL = configured
  || `mailto:kotkarsarthak2004@gmail.com?subject=${encodeURIComponent('3D City Planner: planning assistant')}`;
