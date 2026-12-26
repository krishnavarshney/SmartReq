const encoder = new TextEncoder();

// btoa() throws on any non-Latin1 character, which real credentials routinely contain.
export const base64Utf8 = (value: string): string => {
  let binary = '';
  encoder.encode(value).forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary);
};
