// One JSON line per event. Never pass question text, SQL, tool arguments, results, passwords, session ids or device tokens.
export const log = (event, fields) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));

// Where an error happened, without its message: messages can quote the conversation or query results.
export const frames = ({ stack, message }) => String(stack ?? '').replace(message, '').split('\n')
  .map((line) => line.trim())
  .filter((line) => line.startsWith('at '))
  .slice(0, 5);
