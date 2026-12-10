// The LMS sites the extension works on. Both run CourseMOS (Moodle), so the same
// page reading works on each; only the address, the name shown in the popup, the
// download folder and the page-title suffix differ.

export const SITES = [
  {
    host: "eruri.kangwon.ac.kr",
    name: "이루리",
    home: "https://eruri.kangwon.ac.kr/",
    folder: "이루리"
  },
  {
    host: "lms.gwlrs.ac.kr",
    name: "강원LRS공유대학",
    home: "https://lms.gwlrs.ac.kr/",
    folder: "강원LRS공유대학"
  }
];

export const DEFAULT_SITE = SITES[0];

export function siteOf(url) {
  try {
    const host = new URL(url).hostname;
    return SITES.find((site) => site.host === host) || null;
  } catch {
    return null;
  }
}

export function isSupportedUrl(url) {
  return Boolean(siteOf(url));
}

// "https://lms.gwlrs.ac.kr/" for a page there; the Eruri address otherwise.
export function siteHomeFor(url) {
  return (siteOf(url) || DEFAULT_SITE).home;
}

// The folder in Downloads a site's files go under.
export function siteFolderFor(url) {
  return (siteOf(url) || DEFAULT_SITE).folder;
}

// " | 강원대학교LXP" (Eruri) and " | 강원LRS공유대학 …" (LRS) after a page's name.
// The same patterns are in src/content/diagnostic.js (a content script can't import).
const TITLE_SUFFIX = /\s*\|\s*(?:강원대학교\s*LXP|강원\s*LRS[^|]*)\s*$/;
// Every LRS page has the same title, "강원LRS공유대학 학습관리시스템(LMS)": no page name in it.
const SITE_ONLY_TITLE = /^\s*(?:강원대학교\s*LXP|강원\s*LRS[^|]*)\s*$/;

export function stripSiteTitle(title) {
  const text = String(title || "");
  return SITE_ONLY_TITLE.test(text) ? "" : text.replace(TITLE_SUFFIX, "");
}
