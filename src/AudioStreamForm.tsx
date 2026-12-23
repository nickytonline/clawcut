type Props = { count: number; batch: boolean; choose: (stream: number) => void };

export function AudioStreamForm({ count, batch, choose }: Props) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        choose(Number(new FormData(event.currentTarget).get("stream")));
      }}
    >
      <label>
        Audio stream
        <select name="stream" defaultValue="0">
          {Array.from({ length: count }, (_, i) => (
            <option key={i} value={i}>
              Stream {i + 1}
              {i === 0 ? " (playback)" : ""}
            </option>
          ))}
        </select>
      </label>
      {batch && <p>Clips without this stream will be skipped.</p>}
      <button className="primary" type="submit">
        Extract audio
      </button>
    </form>
  );
}
