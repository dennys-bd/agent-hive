// Step 1's table on a Windows with WSL (#1343): a row per agent and tool, a column per machine. tour.hv.html is authoritative for its layout.
import { AGENT_IDS, LOCAL_MACHINE, type MachineId, type MachineStatus, TOOL_NAMES } from '../../../types';
import { nameOf, versionOf } from '@/components/tour/tool-rows';
import { t } from '@/i18n';
import { foundOn, type ToolId } from '@/lib/machine-facts';
import { distroOf } from '@/lib/machines';

const ROWS: readonly ToolId[] = [...AGENT_IDS, ...TOOL_NAMES, 'node'];
const WINDOWS = 'Windows'; // a product's name, the same in both languages

function cellText(machine: MachineStatus, id: ToolId, isReading: boolean): string {
  if (id === 'node' && machine.id === LOCAL_MACHINE) return t('tour.tools.nodeBundled'); // never read there: the Hive brings its own
  if (isReading) return t('tour.tools.checking');
  const found = foundOn(machine, id);
  if (found === undefined) return t('tour.tools.notChecked');
  if (!found.available) return t('tour.tools.missing');
  return found.version === undefined ? t('tour.tools.found') : versionOf(found.version);
}

interface ToolsTableProps { machines: readonly MachineStatus[]; readingId?: MachineId } // readingId: the distro being read for the first time

export function ToolsTable({ machines, readingId }: ToolsTableProps) {
  return (
    // shrink-0: a box that scrolls sideways would otherwise lose its height to the card's
    <div className="shrink-0 overflow-x-auto">
      <table aria-label={t('tour.tools.machines.title')} className="w-full border-collapse whitespace-nowrap text-left text-[13px]">
        <thead>
          <tr>
            <td />
            {machines.map(({ id }) => <th key={id} scope="col" className="pr-3 pb-1.5 font-medium">{id === LOCAL_MACHINE ? WINDOWS : t('tour.tools.distro', { distro: distroOf(id) })}</th>)}
          </tr>
        </thead>
        <tbody>
          {ROWS.map((row) => (
            <tr key={row}>
              <th scope="row" className="w-24 py-[3px] pr-3 font-mono font-normal">{nameOf(row)}</th>
              {machines.map((machine) => <td key={machine.id} className="py-[3px] pr-3 text-muted-foreground">{cellText(machine, row, machine.id === readingId)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
