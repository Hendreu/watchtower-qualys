// Any 401 means the session ended: main.jsx listens and shows the login.
export async function api(url, options) {
  const res = await fetch(url, options);
  if (res.status === 401) dispatchEvent(new Event('signedout'));
  return res;
}
