import { IsOptional, IsString, IsInt, Max, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationDto } from '../../common/dto/pagination.dto';

export class QuerySpellsDto extends PaginationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  class?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  level?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 9,
    description: 'Inclusive upper bound on spell level. 0 returns cantrips only.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9)
  maxLevel?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  school?: string;
}
