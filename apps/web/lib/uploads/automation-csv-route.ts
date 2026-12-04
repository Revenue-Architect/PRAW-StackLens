// Placeholder until Milestone 4 adds the automation history CSV parser.
export async function processAutomationCsvUpload(_req: Request, _t: string): Promise<Response> {
  return Response.json({ error: 'Automation history import arrives with process discovery.' }, { status: 501 });
}
