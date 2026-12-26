import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { NotesService } from './notes.service';
import { CampaignAuthService } from '../auth/campaign-auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { MockPrismaService, prismaMockProvider } from '../test/prisma-mock.factory';
import { USER_ID, USER_ID_2, CAMPAIGN_ID } from '../test/fixtures';
import { NoteVisibility } from '../common/enums';
import { NoteDto, NoteListItemDto } from './dto/note-response.dto';

describe('NotesService', () => {
  let service: NotesService;
  let prisma: MockPrismaService;
  let campaignAuth: {
    assertCampaignMember: jest.Mock;
    assertMemberOnCampaign: jest.Mock;
    assertAuthorOrDm: jest.Mock;
  };

  const NOTE_ID = 'note-1111-2222-3333-444444444444';

  const mockCampaignOwned = {
    id: CAMPAIGN_ID,
    name: 'Test Campaign',
    ownerId: USER_ID,
    players: [
      {
        id: 'cp1',
        campaignId: CAMPAIGN_ID,
        userId: USER_ID,
        joinedAt: new Date(),
      },
      {
        id: 'cp2',
        campaignId: CAMPAIGN_ID,
        userId: USER_ID_2,
        joinedAt: new Date(),
      },
    ],
    characters: [],
  };

  const mockNote = {
    id: NOTE_ID,
    campaignId: CAMPAIGN_ID,
    authorId: USER_ID,
    title: 'Session 1 Notes',
    content: 'The party entered the dungeon.',
    visibility: NoteVisibility.PARTY,
    sessionNumber: 1,
    tags: ['session'],
    createdAt: new Date('2025-02-01T00:00:00Z'),
    updatedAt: new Date('2025-02-01T00:00:00Z'),
  };

  const mockPrivateNote = {
    ...mockNote,
    id: 'note-priv-2222-3333-444444444444',
    visibility: NoteVisibility.PRIVATE,
    authorId: USER_ID,
    title: 'DM Secret Note',
  };

  const campaignAuthShape = {
    id: CAMPAIGN_ID,
    ownerId: USER_ID,
    players: [{ userId: USER_ID }, { userId: USER_ID_2 }],
  };

  // The same campaign after USER_ID_2 left or was removed.
  const campaignWithoutPlayer = { ...campaignAuthShape, players: [{ userId: USER_ID }] };

  const rejectNonMember = () => {
    campaignAuth.assertMemberOnCampaign.mockImplementation(() => {
      throw new ForbiddenException('You are not a member of this campaign');
    });
  };

  // Slim list projection (no content/authorId/sessionNumber).
  const listItemOf = (note: typeof mockNote | typeof mockPrivateNote) => ({
    id: note.id,
    campaignId: note.campaignId,
    title: note.title,
    visibility: note.visibility,
    tags: note.tags,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  });

  beforeEach(async () => {
    campaignAuth = {
      assertCampaignMember: jest.fn(),
      assertMemberOnCampaign: jest.fn(),
      assertAuthorOrDm: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotesService,
        prismaMockProvider(),
        { provide: CampaignAuthService, useValue: campaignAuth },
      ],
    }).compile();

    service = module.get<NotesService>(NotesService);
    prisma = module.get<MockPrismaService>(PrismaService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('verifies membership and sets authorId', async () => {
      campaignAuth.assertCampaignMember.mockResolvedValue(mockCampaignOwned);
      prisma.note.create.mockResolvedValue(mockNote);

      const dto = {
        campaignId: CAMPAIGN_ID,
        title: 'Session 1 Notes',
        content: 'The party entered the dungeon.',
        visibility: 'party' as any,
      };

      const result = await service.create(USER_ID, dto);

      expect(campaignAuth.assertCampaignMember).toHaveBeenCalledWith(CAMPAIGN_ID, USER_ID);
      expect(prisma.note.create).toHaveBeenCalledWith({
        data: {
          ...dto,
          authorId: USER_ID,
        },
      });
      expect(result).toEqual(mockNote);
      expect(result).toBeInstanceOf(NoteDto);
    });
  });

  describe('findAllForCampaign', () => {
    const pagination = { page: 1, limit: 20 };

    it('DM sees all notes (no visibility filter)', async () => {
      campaignAuth.assertCampaignMember.mockResolvedValue(mockCampaignOwned);
      prisma.note.findMany.mockResolvedValue([mockNote, mockPrivateNote]);
      prisma.note.count.mockResolvedValue(2);

      const result = await service.findAllForCampaign(CAMPAIGN_ID, USER_ID, pagination);

      expect(prisma.note.findMany).toHaveBeenCalledWith({
        where: { campaignId: CAMPAIGN_ID },
        select: {
          id: true,
          campaignId: true,
          title: true,
          visibility: true,
          tags: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: 'desc' },
        skip: 0,
        take: 20,
      });
      expect(result).toEqual({
        data: [listItemOf(mockNote), listItemOf(mockPrivateNote)],
        total: 2,
        page: 1,
        lastPage: 1,
      });
      expect(result.data[0]).toBeInstanceOf(NoteListItemDto);
      // The note body never reaches the list payload.
      expect((result.data[0] as unknown as Record<string, unknown>).content).toBeUndefined();
    });

    it('player sees PARTY notes and own PRIVATE notes only', async () => {
      campaignAuth.assertCampaignMember.mockResolvedValue(mockCampaignOwned);
      prisma.note.findMany.mockResolvedValue([mockNote]);
      prisma.note.count.mockResolvedValue(1);

      const result = await service.findAllForCampaign(CAMPAIGN_ID, USER_ID_2, pagination);

      expect(prisma.note.findMany).toHaveBeenCalledWith({
        where: {
          campaignId: CAMPAIGN_ID,
          OR: [{ visibility: 'party' }, { authorId: USER_ID_2, visibility: 'private' }],
        },
        select: {
          id: true,
          campaignId: true,
          title: true,
          visibility: true,
          tags: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: 'desc' },
        skip: 0,
        take: 20,
      });
      expect(result).toEqual({
        data: [listItemOf(mockNote)],
        total: 1,
        page: 1,
        lastPage: 1,
      });
    });
  });

  describe('findOne', () => {
    const noteWithCampaign = { ...mockNote, campaign: campaignAuthShape };
    const privateNoteWithCampaign = { ...mockPrivateNote, campaign: campaignAuthShape };

    it('throws NotFoundException when note does not exist', async () => {
      prisma.note.findUnique.mockResolvedValue(null);

      await expect(service.findOne(NOTE_ID, USER_ID)).rejects.toThrow(NotFoundException);
    });

    it('fetches note + campaign in a single query (no separate campaign lookup)', async () => {
      prisma.note.findUnique.mockResolvedValue(noteWithCampaign);

      await service.findOne(NOTE_ID, USER_ID);

      expect(prisma.note.findUnique).toHaveBeenCalledWith({
        where: { id: NOTE_ID },
        include: {
          campaign: { select: { id: true, ownerId: true, players: { select: { userId: true } } } },
        },
      });
      expect(prisma.campaign.findUnique).not.toHaveBeenCalled();
      expect(campaignAuth.assertMemberOnCampaign).toHaveBeenCalledWith(campaignAuthShape, USER_ID);
    });

    it('DM can access any note including private', async () => {
      prisma.note.findUnique.mockResolvedValue(privateNoteWithCampaign);

      const result = await service.findOne(mockPrivateNote.id, USER_ID);

      expect(result).toEqual(mockPrivateNote);
      expect((result as { campaign?: unknown }).campaign).toBeUndefined();
    });

    it('author can access their own private note', async () => {
      const playerPrivateNote = {
        ...mockPrivateNote,
        authorId: USER_ID_2,
        campaign: campaignAuthShape,
      };
      prisma.note.findUnique.mockResolvedValue(playerPrivateNote);

      const result = await service.findOne(playerPrivateNote.id, USER_ID_2);

      expect(result).toEqual({ ...mockPrivateNote, authorId: USER_ID_2 });
    });

    it('any member can access party-visible notes', async () => {
      prisma.note.findUnique.mockResolvedValue(noteWithCampaign); // visibility: 'party'

      const result = await service.findOne(NOTE_ID, USER_ID_2);

      expect(result).toEqual(mockNote);
    });

    it('throws ForbiddenException for non-author non-DM on private note', async () => {
      prisma.note.findUnique.mockResolvedValue(privateNoteWithCampaign);

      await expect(service.findOne(mockPrivateNote.id, USER_ID_2)).rejects.toThrow(
        ForbiddenException
      );
    });

    it('throws ForbiddenException for non-author non-DM on dm_only note', async () => {
      const dmOnlyNote = {
        ...mockNote,
        visibility: 'dm_only',
        authorId: USER_ID,
        campaign: campaignAuthShape,
      };
      prisma.note.findUnique.mockResolvedValue(dmOnlyNote);

      await expect(service.findOne(mockNote.id, USER_ID_2)).rejects.toThrow(ForbiddenException);
    });
  });

  describe('update', () => {
    it('author can update their own note', async () => {
      const updatedNote = { ...mockNote, title: 'Updated Title' };
      prisma.note.findUnique.mockResolvedValue({
        id: NOTE_ID,
        authorId: USER_ID,
        campaign: campaignAuthShape,
      });
      prisma.note.update.mockResolvedValue(updatedNote);

      const result = await service.update(NOTE_ID, USER_ID, { title: 'Updated Title' });

      expect(prisma.note.findUnique).toHaveBeenCalledWith({
        where: { id: NOTE_ID },
        select: {
          id: true,
          authorId: true,
          campaign: { select: { id: true, ownerId: true, players: { select: { userId: true } } } },
        },
      });
      expect(prisma.note.update).toHaveBeenCalledWith({
        where: { id: NOTE_ID },
        data: { title: 'Updated Title' },
      });
      expect(result).toEqual(updatedNote);
    });

    it('passes an explicit null sessionNumber through to prisma so the column is cleared', async () => {
      // VEG-316: null must reach prisma (sets NULL); undefined would silently
      // skip the column and the "cleared" value would survive the save.
      prisma.note.findUnique.mockResolvedValue({
        id: NOTE_ID,
        authorId: USER_ID,
        campaign: campaignAuthShape,
      });
      prisma.note.update.mockResolvedValue({ ...mockNote, sessionNumber: null });

      await service.update(NOTE_ID, USER_ID, { sessionNumber: null });

      expect(prisma.note.update).toHaveBeenCalledWith({
        where: { id: NOTE_ID },
        data: { sessionNumber: null },
      });
    });

    it('throws NotFoundException when note does not exist', async () => {
      prisma.note.findUnique.mockResolvedValue(null);

      await expect(service.update(NOTE_ID, USER_ID, { title: 'New' })).rejects.toThrow(
        NotFoundException
      );
    });

    it('throws ForbiddenException for non-author', async () => {
      prisma.note.findUnique.mockResolvedValue({
        id: NOTE_ID,
        authorId: USER_ID,
        campaign: campaignAuthShape,
      });

      await expect(service.update(NOTE_ID, USER_ID_2, { title: 'Hacked Title' })).rejects.toThrow(
        new ForbiddenException('Only the author can edit this note')
      );
      expect(prisma.note.update).not.toHaveBeenCalled();
    });

    it('checks membership against the campaign loaded with the note [VEG-705]', async () => {
      prisma.note.findUnique.mockResolvedValue({
        id: NOTE_ID,
        authorId: USER_ID_2,
        campaign: campaignAuthShape,
      });
      prisma.note.update.mockResolvedValue({ ...mockNote, authorId: USER_ID_2 });

      await service.update(NOTE_ID, USER_ID_2, { title: 'Updated Title' });

      expect(campaignAuth.assertMemberOnCampaign).toHaveBeenCalledWith(
        campaignAuthShape,
        USER_ID_2
      );
      expect(prisma.campaign.findUnique).not.toHaveBeenCalled();
      expect(prisma.note.update).toHaveBeenCalledTimes(1);
    });

    it('rejects an author who is no longer a campaign member [VEG-705]', async () => {
      prisma.note.findUnique.mockResolvedValue({
        id: NOTE_ID,
        authorId: USER_ID_2,
        campaign: campaignWithoutPlayer,
      });
      prisma.note.update.mockResolvedValue({ ...mockNote, authorId: USER_ID_2 });
      rejectNonMember();

      await expect(service.update(NOTE_ID, USER_ID_2, { title: 'New' })).rejects.toThrow(
        new ForbiddenException('You are not a member of this campaign')
      );
      expect(prisma.note.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('author can delete their own note (single query joining campaign)', async () => {
      prisma.note.findUnique.mockResolvedValue({
        id: NOTE_ID,
        authorId: USER_ID,
        campaign: campaignAuthShape,
      });
      prisma.note.delete.mockResolvedValue(mockNote);

      await service.remove(NOTE_ID, USER_ID);

      expect(prisma.note.findUnique).toHaveBeenCalledWith({
        where: { id: NOTE_ID },
        select: {
          id: true,
          authorId: true,
          campaign: { select: { id: true, ownerId: true, players: { select: { userId: true } } } },
        },
      });
      expect(prisma.campaign.findUnique).not.toHaveBeenCalled();
      expect(campaignAuth.assertMemberOnCampaign).toHaveBeenCalledWith(campaignAuthShape, USER_ID);
      expect(campaignAuth.assertAuthorOrDm).toHaveBeenCalledWith(
        USER_ID, // authorId
        USER_ID, // campaignOwnerId
        USER_ID // userId
      );
      // Membership is checked before authorship.
      expect(campaignAuth.assertMemberOnCampaign.mock.invocationCallOrder[0]).toBeLessThan(
        campaignAuth.assertAuthorOrDm.mock.invocationCallOrder[0]
      );
      expect(prisma.note.delete).toHaveBeenCalledWith({
        where: { id: NOTE_ID },
      });
    });

    it('DM can delete any note', async () => {
      prisma.note.findUnique.mockResolvedValue({
        id: NOTE_ID,
        authorId: USER_ID_2,
        campaign: campaignAuthShape,
      });
      prisma.note.delete.mockResolvedValue(mockNote);

      await service.remove(NOTE_ID, USER_ID);

      expect(campaignAuth.assertMemberOnCampaign).toHaveBeenCalledWith(campaignAuthShape, USER_ID);
      expect(campaignAuth.assertAuthorOrDm).toHaveBeenCalledWith(
        USER_ID_2, // authorId
        USER_ID, // campaignOwnerId
        USER_ID // userId (DM)
      );
      expect(prisma.note.delete).toHaveBeenCalledWith({
        where: { id: NOTE_ID },
      });
    });

    it('throws NotFoundException when note does not exist', async () => {
      prisma.note.findUnique.mockResolvedValue(null);

      await expect(service.remove(NOTE_ID, USER_ID)).rejects.toThrow(NotFoundException);
    });

    it('throws ForbiddenException for non-author non-DM', async () => {
      prisma.note.findUnique.mockResolvedValue({
        id: NOTE_ID,
        authorId: USER_ID,
        campaign: campaignAuthShape,
      });
      campaignAuth.assertAuthorOrDm.mockImplementation(() => {
        throw new ForbiddenException('Only the author or DM can delete this note');
      });

      await expect(service.remove(NOTE_ID, USER_ID_2)).rejects.toThrow(ForbiddenException);
    });

    it('rejects an author who is no longer a campaign member [VEG-705]', async () => {
      prisma.note.findUnique.mockResolvedValue({
        id: NOTE_ID,
        authorId: USER_ID_2,
        campaign: campaignWithoutPlayer,
      });
      rejectNonMember();

      await expect(service.remove(NOTE_ID, USER_ID_2)).rejects.toThrow(
        new ForbiddenException('You are not a member of this campaign')
      );
      expect(campaignAuth.assertAuthorOrDm).not.toHaveBeenCalled();
      expect(prisma.note.delete).not.toHaveBeenCalled();
    });
  });
});
