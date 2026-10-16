import { Router, type IRouter } from "express";
import {
  CreateEmergencyContactBody,
  CreateEmergencyContactResponse,
  CreateFamilyMemberBody,
  CreateFamilyMemberResponse,
  DeleteEmergencyContactParams,
  DeleteFamilyMemberParams,
  GetEmergencyContactParams,
  GetEmergencyContactResponse,
  GetEmergencyContactsResponse,
  GetFamilyMemberParams,
  GetFamilyMemberResponse,
  GetFamilyMembersResponse,
  GetNotificationPreferencesParams,
  GetNotificationPreferencesResponse,
  GetUserParams,
  GetUserResponse,
  GetUsersResponse,
  UpdateEmergencyContactBody,
  UpdateEmergencyContactParams,
  UpdateEmergencyContactResponse,
  UpdateFamilyMemberBody,
  UpdateFamilyMemberParams,
  UpdateFamilyMemberResponse,
  UpdateNotificationPreferencesBody,
  UpdateNotificationPreferencesParams,
  UpdateNotificationPreferencesResponse,
  UpdateUserBody,
  UpdateUserParams,
  UpdateUserResponse,
} from "@workspace/api-zod";
import { recordsRepository } from "../services/records";

const router: IRouter = Router();

function hasPatchFields(value: object): boolean {
  return Object.keys(value).length > 0;
}

router.get("/users", async (_req, res): Promise<void> => {
  const users = await recordsRepository.listUsers();
  res.json(GetUsersResponse.parse(users));
});

router.get("/users/:id", async (req, res): Promise<void> => {
  const params = GetUserParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const user = await recordsRepository.getUser(params.data.id);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  res.json(GetUserResponse.parse(user));
});

router.patch("/users/:id", async (req, res): Promise<void> => {
  const params = UpdateUserParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const body = UpdateUserBody.safeParse(req.body);
  if (!body.success || !hasPatchFields(body.data ?? {})) {
    res.status(400).json({
      error: body.success ? "Provide at least one field to update" : body.error.message,
    });
    return;
  }

  const user = await recordsRepository.updateUser(params.data.id, body.data);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  res.json(UpdateUserResponse.parse(user));
});

router.get(
  "/users/:id/notification-preferences",
  async (req, res): Promise<void> => {
    const params = GetNotificationPreferencesParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }

    const preferences = await recordsRepository.getNotificationPreferences(
      params.data.id,
    );
    if (!preferences) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    res.json(GetNotificationPreferencesResponse.parse(preferences));
  },
);

router.patch(
  "/users/:id/notification-preferences",
  async (req, res): Promise<void> => {
    const params = UpdateNotificationPreferencesParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }

    const body = UpdateNotificationPreferencesBody.safeParse(req.body);
    if (!body.success || !hasPatchFields(body.data ?? {})) {
      res.status(400).json({
        error: body.success
          ? "Provide at least one field to update"
          : body.error.message,
      });
      return;
    }

    const preferences =
      await recordsRepository.updateNotificationPreferences(
        params.data.id,
        body.data,
      );
    if (!preferences) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    res.json(UpdateNotificationPreferencesResponse.parse(preferences));
  },
);

router.get("/family-members", async (_req, res): Promise<void> => {
  const members = await recordsRepository.listFamilyMembers();
  res.json(GetFamilyMembersResponse.parse(members));
});

router.post("/family-members", async (req, res): Promise<void> => {
  const body = CreateFamilyMemberBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const member = await recordsRepository.createFamilyMember(body.data);
  res.status(201).json(CreateFamilyMemberResponse.parse(member));
});

router.get("/family-members/:id", async (req, res): Promise<void> => {
  const params = GetFamilyMemberParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const member = await recordsRepository.getFamilyMember(params.data.id);
  if (!member) {
    res.status(404).json({ error: "Family member not found" });
    return;
  }

  res.json(GetFamilyMemberResponse.parse(member));
});

router.patch("/family-members/:id", async (req, res): Promise<void> => {
  const params = UpdateFamilyMemberParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const body = UpdateFamilyMemberBody.safeParse(req.body);
  if (!body.success || !hasPatchFields(body.data ?? {})) {
    res.status(400).json({
      error: body.success ? "Provide at least one field to update" : body.error.message,
    });
    return;
  }

  const member = await recordsRepository.updateFamilyMember(
    params.data.id,
    body.data,
  );
  if (!member) {
    res.status(404).json({ error: "Family member not found" });
    return;
  }

  res.json(UpdateFamilyMemberResponse.parse(member));
});

router.delete("/family-members/:id", async (req, res): Promise<void> => {
  const params = DeleteFamilyMemberParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const deleted = await recordsRepository.deleteFamilyMember(params.data.id);
  if (!deleted) {
    res.status(404).json({ error: "Family member not found" });
    return;
  }

  res.status(204).end();
});

router.get("/emergency-contacts", async (_req, res): Promise<void> => {
  const contacts = await recordsRepository.listEmergencyContacts();
  res.json(GetEmergencyContactsResponse.parse(contacts));
});

router.post("/emergency-contacts", async (req, res): Promise<void> => {
  const body = CreateEmergencyContactBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const contact = await recordsRepository.createEmergencyContact(body.data);
  res.status(201).json(CreateEmergencyContactResponse.parse(contact));
});

router.get("/emergency-contacts/:id", async (req, res): Promise<void> => {
  const params = GetEmergencyContactParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const contact = await recordsRepository.getEmergencyContact(params.data.id);
  if (!contact) {
    res.status(404).json({ error: "Emergency contact not found" });
    return;
  }

  res.json(GetEmergencyContactResponse.parse(contact));
});

router.patch("/emergency-contacts/:id", async (req, res): Promise<void> => {
  const params = UpdateEmergencyContactParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const body = UpdateEmergencyContactBody.safeParse(req.body);
  if (!body.success || !hasPatchFields(body.data ?? {})) {
    res.status(400).json({
      error: body.success ? "Provide at least one field to update" : body.error.message,
    });
    return;
  }

  const contact = await recordsRepository.updateEmergencyContact(
    params.data.id,
    body.data,
  );
  if (!contact) {
    res.status(404).json({ error: "Emergency contact not found" });
    return;
  }

  res.json(UpdateEmergencyContactResponse.parse(contact));
});

router.delete("/emergency-contacts/:id", async (req, res): Promise<void> => {
  const params = DeleteEmergencyContactParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const deleted = await recordsRepository.deleteEmergencyContact(params.data.id);
  if (!deleted) {
    res.status(404).json({ error: "Emergency contact not found" });
    return;
  }

  res.status(204).end();
});

export default router;
