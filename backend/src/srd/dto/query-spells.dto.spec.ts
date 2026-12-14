import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../bootstrap-config';
import { QuerySpellsDto } from './query-spells.dto';

// A query string arrives as strings. Running the production pipe proves that
// implicit conversion turns `maxLevel=3` into a number before the bound checks
// run, and that an undeclared field would fail as "should not exist" instead.
describe('QuerySpellsDto', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const transform = (query: object) =>
    pipe.transform(query, { type: 'query' as const, metatype: QuerySpellsDto as never });

  async function rejectedMessages(query: object): Promise<string[]> {
    try {
      await transform(query);
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      return ((error as BadRequestException).getResponse() as { message: string[] }).message;
    }
    throw new Error('expected the pipe to reject the query');
  }

  it('turns the query string maxLevel=3 into the number 3 (VEG-707)', async () => {
    const dto = (await transform({ maxLevel: '3' })) as QuerySpellsDto;

    expect(dto.maxLevel).toBe(3);
  });

  it('accepts maxLevel=0, which means cantrips only (VEG-707)', async () => {
    const dto = (await transform({ maxLevel: '0' })) as QuerySpellsDto;

    expect(dto.maxLevel).toBe(0);
  });

  it('accepts maxLevel together with class and level (VEG-707)', async () => {
    const dto = (await transform({ class: 'Wizard', level: '1', maxLevel: '9' })) as QuerySpellsDto;

    expect(dto).toEqual(expect.objectContaining({ class: 'Wizard', level: 1, maxLevel: 9 }));
  });

  it.each(['-1', '10', '2.5', 'abc'])('rejects maxLevel=%s (VEG-707)', async maxLevel => {
    const messages = await rejectedMessages({ maxLevel });

    expect(messages.some(m => m.startsWith('maxLevel'))).toBe(true);
    expect(messages.join('\n')).not.toMatch(/should not exist/);
  });
});
