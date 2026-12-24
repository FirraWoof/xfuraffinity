import { OpenGraphBuilder } from './openGraphBuilder.js';

export function generateMessageEmbed(title: string, body: string): string {
  return new OpenGraphBuilder()
    .withDefaultMetadata()
    .withTwitterCard('summary')
    .withTitle(title)
    .withDescription(body)
    .build();
}

export function unexpectedErrorEmbed(title = 'Error'): string {
  return generateMessageEmbed(
    title,
    'An unexpected error occurred. Please report this at github.com/FirraWoof/xfuraffinity',
  );
}
